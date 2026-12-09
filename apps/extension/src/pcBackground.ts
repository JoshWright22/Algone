/**
 * Personal builds: follow the PC's mode. The native host reports the mode; this keeps it in
 * storage.local as `pc` and sends any tab the mode refuses to the blocked page.
 * Nothing here runs in store builds (`PERSONAL` is false there).
 */
import {
  blockedPageUrl, decideFrame, decideUrl, MODES, pageShownBy, pcRulesChanged, pcStateFrom, samePcState,
  type Decision, type PcState,
} from "@algone/core";
import { SITES } from "@algone/rules";
import { api } from "./browser";
import { pcOrFallback } from "./state";

const REFRESH_MS = 30_000;
const STALE_MS = 60_000;
const HOST_TIMEOUT_MS = 5_000;
/** A host that answered before but now fails (slow start, file mid-write) keeps its last answer this long. */
const HOST_GRACE_MS = 5 * 60_000;
/** How long a navigation waits for a stale mode to refresh before deciding with the stored one. */
const DECIDE_WAIT_MS = 1_500;
const ALARM = "pcMode";
const FIREFOX = BUILD_TARGET === "firefox";

let current: PcState | null = null;
let checkedAt = 0;
let inflight: Promise<PcState> | null = null;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function readStored(): Promise<{ raw: unknown; pc: PcState }> {
  const { pc } = (await api.storage.local.get("pc")) as { pc?: unknown };
  return { raw: pc, pc: pcOrFallback(pc) };
}

/** The mode in use now (memory first, then storage, then the profile's fallback). */
export async function currentPc(): Promise<PcState> {
  if (current) return current;
  current = (await readStored()).pc;
  return current;
}

type HostAnswer = { kind: "reply"; raw: unknown } | { kind: "missing" } | { kind: "failed" };

async function askHost(): Promise<HostAnswer> {
  const runtime = api.runtime as typeof api.runtime & { sendNativeMessage?: (h: string, m: object) => Promise<unknown> };
  if (typeof runtime.sendNativeMessage !== "function") return { kind: "missing" };
  try {
    const raw = await Promise.race([
      runtime.sendNativeMessage(NATIVE_HOST, { t: "getMode" }),
      sleep(HOST_TIMEOUT_MS).then(() => TIMED_OUT),
    ]);
    if (raw === TIMED_OUT) return { kind: "failed" };
    const r = raw as { error?: unknown } | null;
    // The host answers with an error when the mode file is missing or caught mid-write.
    return r && typeof r === "object" && r.error ? { kind: "failed" } : { kind: "reply", raw };
  } catch (e) {
    // Firefox: "No such native application"; Chromium: "...host not found".
    return /no such native|not found/i.test(String(e)) ? { kind: "missing" } : { kind: "failed" };
  }
}
const TIMED_OUT = Symbol("timeout");

/** When the host last answered. Session storage: content scripts neither see nor re-render on it. */
async function hostOkAt(set?: number): Promise<number> {
  const session = (api.storage as typeof api.storage & { session?: chrome.storage.StorageArea }).session;
  if (!session) return set ?? 0;
  if (set !== undefined) {
    await session.set({ pcHostOkAt: set });
    return set;
  }
  return ((await session.get("pcHostOkAt")) as { pcHostOkAt?: number }).pcHostOkAt ?? 0;
}

async function pinnedByTest(): Promise<boolean> {
  if (!TEST_HOOKS) return false;
  return !!((await api.storage.local.get("pcTestPin")) as { pcTestPin?: boolean }).pcTestPin;
}

/** Asks the host, stores the answer when it changed, and re-checks open tabs when the rules changed. */
export function refreshPc(): Promise<PcState> {
  inflight ??= (async () => {
    try {
      const { raw, pc: before } = await readStored();
      if (await pinnedByTest()) {
        current = before;
        checkedAt = Date.now();
        return before;
      }
      const answer = await askHost();
      let next: PcState;
      if (answer.kind === "reply") {
        next = pcStateFrom(answer.raw, PROFILE_MODE);
        if (next.source === "host") await hostOkAt(Date.now());
      } else if (answer.kind === "failed" && before.source === "host" && Date.now() - (await hostOkAt()) < HOST_GRACE_MS) {
        // A hiccup: keep the PC's last answer rather than dropping to the profile's mode.
        next = before;
      } else {
        next = pcStateFrom(undefined, PROFILE_MODE);
      }
      checkedAt = Date.now();
      current = next;
      if (raw === undefined || !samePcState(before, next)) {
        await api.storage.local.set({ pc: next });
        if (raw === undefined || pcRulesChanged(before, next)) await recheckTabs(next);
      }
      return next;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/** Test builds only: set the mode directly and stop asking the host. */
export async function setPcForTest(pc: PcState | null): Promise<void> {
  if (!TEST_HOOKS) return;
  const before = await currentPc();
  if (pc) {
    await api.storage.local.set({ pc, pcTestPin: true });
  } else {
    await api.storage.local.remove(["pc", "pcTestPin"]);
  }
  current = pc ? pc : null;
  checkedAt = Date.now();
  const now = await currentPc();
  if (pcRulesChanged(before, now)) await recheckTabs(now);
}

/** The mode to decide with; refreshes first when the last answer is over a minute old. */
async function freshPc(): Promise<PcState> {
  if (Date.now() - checkedAt > STALE_MS) await Promise.race([refreshPc(), sleep(DECIDE_WAIT_MS)]);
  return currentPc();
}

export async function decide(url: string): Promise<Decision> {
  return decideUrl(url, await freshPc(), MODES);
}

const blockedBase = () => api.runtime.getURL("blocked.html");
const isBlockedPage = (url: string | undefined) => !!url && url.startsWith(blockedBase());

/** Recent redirects, so the several events one navigation fires send the tab only once. Cleared on commit. */
const recent = new Map<number, string>();

/**
 * Sends a tab to the blocked page in place of the refused one, so Back returns to the last
 * allowed page instead of bouncing off the refused address.
 * Firefox loads it from here (`loadReplace`), so the page never sees the extension's address.
 * Chromium (test builds only) has no `loadReplace`, so a script in the page replaces the entry.
 * `how: "update"` is for a navigation that has not committed yet (the old page is still showing).
 */
export async function sendToBlocked(tabId: number, url: string, how: "replace" | "update" = "replace"): Promise<void> {
  if (recent.get(tabId) === url) return;
  recent.set(tabId, url);
  const target = blockedPageUrl(blockedBase(), pageShownBy(url));
  const update = async (replace: boolean) => {
    try {
      const tab = await api.tabs.get(tabId);
      // Already there (another event was faster): another entry would break Back.
      if (isBlockedPage(tab.url) || isBlockedPage(tab.pendingUrl)) return;
      await api.tabs.update(tabId, replace && FIREFOX ? ({ url: target, loadReplace: true } as chrome.tabs.UpdateProperties) : { url: target });
    } catch {
      // The tab closed.
    }
  };
  if (FIREFOX || how === "update") return update(how === "replace");
  try {
    const [res] = await api.scripting.executeScript({
      target: { tabId },
      injectImmediately: true,
      func: (to: string, from: string) => {
        if (location.href !== from) return false;
        document.documentElement.style.setProperty("visibility", "hidden", "important");
        location.replace(to);
        return true;
      },
      args: [target, url],
    } as chrome.scripting.ScriptInjection<[string, string], boolean>);
    if (res?.result === false) {
      // The page moved on; decide again from where it is now.
      const tab = await api.tabs.get(tabId);
      if (tab.url && tab.url !== url && !isBlockedPage(tab.url) && (await decide(tab.url)).block) {
        recent.delete(tabId);
        await sendToBlocked(tabId, tab.url);
      }
    }
  } catch {
    // Pages scripts cannot reach (discarded tabs, browser pages): load the blocked page instead.
    await update(false);
  }
}

/** After a mode change: every open tab the new mode refuses goes to the blocked page. */
export async function recheckTabs(pc: PcState): Promise<void> {
  let tabs: chrome.tabs.Tab[] = [];
  try {
    tabs = await api.tabs.query({});
  } catch {
    return;
  }
  for (const tab of tabs) {
    const url = tab.url ?? tab.pendingUrl;
    if (tab.id === undefined || !url || isBlockedPage(url)) continue;
    if (decideUrl(url, pc, MODES).block) {
      recent.delete(tab.id);
      await sendToBlocked(tab.id, url);
    }
  }
}

async function checkTab(tabId: number, url: string, how: "replace" | "update" = "replace"): Promise<void> {
  if (tabId < 0 || isBlockedPage(url)) return;
  if ((await decide(url)).block) await sendToBlocked(tabId, url, how);
}

/** A content script saw its page move to a refused route. Decided again here; the page is not trusted. */
export async function onGuardBlocked(tabId: number | undefined, url: unknown): Promise<boolean> {
  if (tabId === undefined || typeof url !== "string" || url.length > 8192 || !/^https?:/.test(url)) return false;
  if (!(await decide(url)).block) return false;
  // Not cleared from `recent`: the background usually saw the same move already.
  await sendToBlocked(tabId, url);
  return true;
}

/** Registers everything at load, so an event page or service worker woken by an event sees it. */
export function startPcMode(): void {
  if (!PERSONAL) return;
  const nav = api.webNavigation;
  const wr = (globalThis as { browser?: { webRequest?: typeof chrome.webRequest } }).browser?.webRequest ?? api.webRequest;

  if (wr?.onBeforeRequest) {
    // Firefox: refuse the load before any byte arrives. Frames: only feed-site players and
    // sites the mode names (a YouTube player inside Discord in Draw mode), never sign-in helpers.
    wr.onBeforeRequest.addListener(
      ((details: { tabId: number; url: string; type: string }) => {
        if (details.tabId < 0) return {};
        if (details.type === "sub_frame") {
          return freshPc().then((pc) => (decideFrame(details.url, pc, MODES, SITES).block ? { cancel: true } : {}));
        }
        return decide(details.url).then((d) =>
          d.block ? { redirectUrl: blockedPageUrl(blockedBase(), details.url) } : {},
        );
      }) as unknown as Parameters<typeof chrome.webRequest.onBeforeRequest.addListener>[0],
      { urls: ["<all_urls>"], types: ["main_frame", "sub_frame"] },
      ["blocking"],
    );
  } else if (nav?.onBeforeNavigate) {
    // Chromium (test builds): no blocking webRequest in MV3, so redirect as the navigation starts.
    nav.onBeforeNavigate.addListener((d) => {
      if (d.frameId === 0) void checkTab(d.tabId, d.url, "update");
    });
  }
  if (nav) {
    // In-page route changes (YouTube, Reddit) and anything that got past the request check.
    const onNav = (d: { tabId: number; frameId: number; url: string }) => {
      if (d.frameId === 0) void checkTab(d.tabId, d.url);
    };
    nav.onHistoryStateUpdated.addListener(onNav);
    nav.onReferenceFragmentUpdated.addListener(onNav);
    nav.onCommitted.addListener((d) => {
      if (d.frameId !== 0) return;
      // A new page in the tab: the next refusal of the same address must go through again.
      recent.delete(d.tabId);
      void checkTab(d.tabId, d.url);
    });
  }
  api.tabs.onRemoved?.addListener((tabId) => recent.delete(tabId));
  // Addresses neither webRequest nor webNavigation reports, such as view-source: typed in the
  // address bar (the source of a refused page showed in full). Firefox reports them here.
  api.tabs.onUpdated?.addListener((tabId, info) => {
    if (info.url && !/^https?:/.test(info.url)) void checkTab(tabId, info.url);
  });

  api.runtime.onStartup?.addListener(() => void refreshPc());
  api.alarms.onAlarm.addListener((a) => {
    if (a.name === ALARM) void refreshPc();
  });
  void api.alarms.get(ALARM).then((a) => {
    if (!a) void api.alarms.create(ALARM, { periodInMinutes: 0.5, delayInMinutes: 0.5 });
  });
  // Alarms can be held to a minute; this keeps 30 seconds while the background is awake.
  setInterval(() => void refreshPc(), REFRESH_MS);
  void refreshPc();
}

/** Called from onInstalled. */
export async function onPcInstalled(): Promise<void> {
  if (!PERSONAL) return;
  await api.alarms.create(ALARM, { periodInMinutes: 0.5, delayInMinutes: 0.5 });
  await refreshPc();
}
