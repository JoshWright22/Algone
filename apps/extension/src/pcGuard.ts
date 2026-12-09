/**
 * Personal builds, on supported sites: keeps a page the PC's mode refuses from ever showing.
 * The background blocks page loads; this covers in-page route changes (YouTube, Reddit), which
 * render the new route before the background hears of it. The page stays hidden from
 * document_start until the mode is known, and hides again the moment it moves to a refused route.
 */
import { blockedPageUrl, decideUrl, MODES, type PcState } from "@algone/core";
import { api } from "./browser";
import { send } from "./messages";
import { pcOrFallback } from "./state";

const HOLD_LIMIT_MS = 3_000;

export function startPcGuard(): void {
  if (!PERSONAL) return;
  let pc: PcState | null = null;
  let redirecting = false;
  const style = document.createElement("style");
  style.textContent = "html{visibility:hidden!important}";
  style.setAttribute("data-algone-pc", "hold");

  const hold = (on: boolean) => {
    if (on && !style.isConnected) (document.documentElement ?? document).appendChild(style);
    else if (!on && style.isConnected && !redirecting) style.remove();
  };

  /** Decides the current (or upcoming) address; true when it is refused. */
  const check = (url = location.href): boolean => {
    if (!pc) return false;
    // Lets browser tests read the mode from a page (extension pages cannot be scripted in Firefox).
    if (TEST_HOOKS) document.documentElement?.setAttribute("data-algone-pc", `${pc.mode}:${pc.source}`);
    if (!decideUrl(url, pc, MODES).block) {
      hold(false);
      return false;
    }
    hold(true);
    if (url === location.href && !redirecting && api.runtime?.id) {
      redirecting = true;
      const replace = () => location.replace(blockedPageUrl(api.runtime.getURL("blocked.html"), url));
      if (BUILD_TARGET === "firefox") {
        // The background loads the blocked page, so the site never sees the extension's address.
        // Only if that fails does the page navigate itself.
        void send({ t: "pcBlocked", url }).then(
          (r) => !r?.ok && location.href === url && replace(),
          () => location.href === url && replace(),
        );
        setTimeout(() => {
          if (location.href === url && api.runtime?.id) replace();
        }, 3_000);
      } else {
        replace();
      }
    }
    return true;
  };

  // Hidden until the mode is read, which takes a few milliseconds; never longer than the limit.
  hold(true);
  const limit = setTimeout(() => {
    if (!pc) hold(false);
  }, HOLD_LIMIT_MS);
  void api.storage.local.get("pc").then(({ pc: raw }) => {
    pc = pcOrFallback(raw);
    clearTimeout(limit);
    check();
  }, () => hold(false));

  api.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !changes.pc || !api.runtime?.id) return;
    pc = pcOrFallback(changes.pc.newValue);
    check();
  });

  let last = location.href;
  const onUrl = () => {
    if (location.href === last) return;
    last = location.href;
    check();
  };
  // A same-page navigation is announced before the address changes: hide first, decide after.
  const navigation = (globalThis as { navigation?: EventTarget }).navigation;
  navigation?.addEventListener("navigate", (e) => {
    const to = (e as Event & { destination?: { url?: string } }).destination?.url;
    if (!to || !pc || !decideUrl(to, pc, MODES).block) return;
    hold(true);
    // If the navigation is cancelled, show the page again.
    setTimeout(() => check(), 1_000);
  });
  new MutationObserver(onUrl).observe(document, { childList: true, subtree: true });
  // A page restored from the back-forward cache gets no new load for the background to check.
  addEventListener("pageshow", (e) => {
    if ((e as PageTransitionEvent).persisted) {
      redirecting = false;
      last = location.href;
      check();
    }
  });
  addEventListener("popstate", onUrl);
  addEventListener("hashchange", onUrl);
  setInterval(onUrl, 250);
}
