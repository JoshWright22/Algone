/**
 * Personal builds: follow the PC's mode. The native host reports the mode; this keeps it in
 * storage.local as `pc` and sends any tab the mode refuses to the blocked page.
 * Nothing here runs in store builds (`PERSONAL` is false there).
 */
import { blockedPageUrl, decideUrl, MODES, pcRulesChanged, pcStateFrom, samePcState, type Decision, type PcState } from "@algone/core";
import { api } from "./browser";
import { pcOrFallback } from "./state";

const REFRESH_MS = 30_000;
const STALE_MS = 60_000;
const HOST_TIMEOUT_MS = 5_000;
/** How long a navigation waits for a stale mode to refresh before deciding with the stored one. */
const DECIDE_WAIT_MS = 1_500;
const ALARM = "pcMode";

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

async function askHost(): Promise<unknown> {
  const runtime = api.runtime as typeof api.runtime & { sendNativeMessage?: (h: string, m: object) => Promise<unknown> };
  if (typeof runtime.sendNativeMessage !== "function") return undefined;
  try {
    return await Promise.race([
      runtime.sendNativeMessage(NATIVE_HOST, { t: "getMode" }),
      sleep(HOST_TIMEOUT_MS).then(() => undefined),
    ]);
  } catch {
    // No host installed, or it failed: the profile's own mode applies.
    return undefined;
  }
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
      const next = pcStateFrom(await askHost(), PROFILE_MODE);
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

/** Reader view and view-source show another page's content: decide on that page. */
function pageShown(url: string): string {
  if (url.startsWith("view-source:")) return url.slice("view-source:".length);
  if (url.startsWith("about:reader?")) return new URLSearchParams(url.slice("about:reader?".length)).get("url") ?? url;
  return url;
}

export async function decide(url: string): Promise<Decision> {
  return decideUrl(pageShown(url), await freshPc(), MODES);
}

const blockedBase = () => api.runtime.getURL("blocked.html");
const isBlockedPage = (url: string | undefined) => !!url && url.startsWith(blockedBase());

/** Recent redirects, so the several events one navigation fires send the tab only once. */
const recent = new Map<number, { url: string; at: number }>();

/**
 * Sends a tab to the blocked page. Replaces the history entry where the page lets us, so Back
 * returns to the last allowed page instead of bouncing off the blocked one.
 */
export async function sendToBlocked(tabId: number, url: string, how: "replace" | "update" = "replace"): Promise<void> {
  const last = recent.get(tabId);
  if (last && last.url === url && Date.now() - last.at < 3_000) return;
  recent.set(tabId, { url, at: Date.now() });
  const target = blockedPageUrl(blockedBase(), pageShown(url));
  const update = async () => {
    try {
      const tab = await api.tabs.get(tabId);
      // Already there (the page's own guard was faster): another entry would break Back.
      if (isBlockedPage(tab.url) || isBlockedPage(tab.pendingUrl)) return;
      await api.tabs.update(tabId, { url: target });
    } catch {
      // The tab closed.
    }
  };
  if (how === "update") return update();
  try {
    const [res] = await api.scripting.executeScript({
      target: { tabId },
      func: (to: string, from: string) => {
        if (location.href !== from) return false;
        document.documentElement.style.setProperty("visibility", "hidden", "important");
        location.replace(to);
        return true;
      },
      args: [target, url],
    });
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
    await update();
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
    if (decideUrl(pageShown(url), pc, MODES).block) await sendToBlocked(tab.id, url);
  }
}

async function checkTab(tabId: number, url: string, how: "replace" | "update" = "replace"): Promise<void> {
  if (tabId < 0 || isBlockedPage(url)) return;
  if ((await decide(url)).block) await sendToBlocked(tabId, url, how);
}

/** Registers everything at load, so an event page or service worker woken by an event sees it. */
export function startPcMode(): void {
  if (!PERSONAL) return;
  const nav = api.webNavigation;
  const wr = (globalThis as { browser?: { webRequest?: typeof chrome.webRequest } }).browser?.webRequest ?? api.webRequest;

  if (wr?.onBeforeRequest) {
    // Firefox: refuse the load before any byte arrives.
    wr.onBeforeRequest.addListener(
      ((details: { tabId: number; url: string }) => {
        if (details.tabId < 0) return {};
        return decide(details.url).then((d) =>
          d.block ? { redirectUrl: blockedPageUrl(blockedBase(), details.url) } : {},
        );
      }) as unknown as Parameters<typeof chrome.webRequest.onBeforeRequest.addListener>[0],
      { urls: ["<all_urls>"], types: ["main_frame"] },
      ["blocking"],
    );
  } else if (nav?.onBeforeNavigate) {
    // Chromium (test builds): no blocking webRequest in MV3, so redirect as the navigation starts.
    nav.onBeforeNavigate.addListener((d) => {
      // The old page is still showing, so load the blocked page in place of the new one.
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
    nav.onCommitted.addListener(onNav);
  }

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
