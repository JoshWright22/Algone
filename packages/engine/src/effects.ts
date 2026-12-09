import type { View } from "@algone/core";
import { markOwnMove } from "./stay";
import type { PageEffect, PageSite } from "./types";

const clicked = new WeakSet<Element>();
/** Per selector: the switch last clicked off, and whether it was seen off since. */
const switchedOff = new Map<
  string,
  { el: Element; seenOff: boolean; observer?: MutationObserver; clicks: number[]; retry?: ReturnType<typeof setTimeout> }
>();

function query(selector: string | undefined): Element[] {
  if (!selector) return [];
  try {
    return [...document.querySelectorAll(selector)];
  } catch {
    return [];
  }
}

/** Clicks the first match once, so the user can still pick the other tab afterwards. */
function clickOnce(selector: string | undefined): void {
  const el = query(selector)[0];
  if (el instanceof HTMLElement && !clicked.has(el)) {
    clicked.add(el);
    el.click();
  }
}

/** At most this many clicks on one switch within CLICK_WINDOW_MS, so Algone never fights a site in a loop. */
const MAX_CLICKS = 4;
const CLICK_WINDOW_MS = 30_000;
/**
 * A click the site ignored (the switch is still on) is tried again after this long: YouTube's
 * player ignores clicks until it is ready, about a second after Algone's first one. Long enough
 * that a click the site is still applying is never doubled (which would switch it back on).
 */
const RETRY_MS = 2_500;

/** Stops watching a switch: its effect is off (a snooze, or autoplay allowed in settings). */
function releaseSwitch(selector: string | undefined): void {
  if (!selector) return;
  const prev = switchedOff.get(selector);
  prev?.observer?.disconnect();
  if (prev?.retry) clearTimeout(prev.retry);
  switchedOff.delete(selector);
}

/**
 * Clicks a switch off whenever the selector (which names its "on" state) matches: YouTube turns
 * autoplay back on when it rebuilds the player or loads the next video. The same element is
 * clicked again right away only after it was seen off; a click the site ignored is tried again
 * after RETRY_MS, and never more than MAX_CLICKS times in CLICK_WINDOW_MS (repeating clicks
 * quickly could switch the setting back and forth). The clicked switch's own attributes are
 * watched too: a site can turn it back on without any other change to the page.
 */
function clickWhenOn(selector: string | undefined): void {
  if (!selector) return;
  const prev = switchedOff.get(selector);
  if (prev && !prev.seenOff) {
    let on = false;
    try {
      on = prev.el.isConnected && prev.el.matches(selector);
    } catch {
      on = false;
    }
    if (!on) prev.seenOff = true;
  }
  const el = query(selector)[0];
  if (!(el instanceof HTMLElement)) return;
  const now = Date.now();
  const last = prev?.clicks[prev.clicks.length - 1] ?? 0;
  if (prev && prev.el === el && !prev.seenOff && now - last < RETRY_MS) return;
  const clicks = (prev?.clicks ?? []).filter((t) => now - t < CLICK_WINDOW_MS);
  if (clicks.length >= MAX_CLICKS) return;
  if (prev?.retry) clearTimeout(prev.retry);
  let observer = prev?.el === el ? prev.observer : undefined;
  if (!observer) {
    prev?.observer?.disconnect();
    observer = new MutationObserver(() => {
      if (switchedOff.get(selector)?.observer === observer) clickWhenOn(selector);
    });
    observer.observe(el, { attributes: true });
  }
  const entry = { el, seenOff: false, observer, clicks: [...clicks, now], retry: undefined as ReturnType<typeof setTimeout> | undefined };
  // Looks again once the retry time has passed, even if the page does not change meanwhile.
  entry.retry = setTimeout(() => {
    if (switchedOff.get(selector) === entry) clickWhenOn(selector);
  }, RETRY_MS + 50);
  switchedOff.set(selector, entry);
  el.click();
}

/** A looping video never ends, so a feed waiting for the end never moves to the next one. */
function loopMedia(selector: string | undefined): void {
  for (const el of query(selector)) {
    if (el instanceof HTMLMediaElement && !el.loop) el.loop = true;
  }
}

/** `/shorts/ID` becomes `/watch?v=ID`, so a direct link still plays, without the swipe feed. */
export function shortsTarget(pathname: string): string | null {
  const id = /^\/shorts\/([\w-]+)/.exec(pathname)?.[1];
  return id ? `/watch?v=${id}` : null;
}

/** Algone's own same-site move. Marked so the stayOnPage effect never undoes it. */
export function moveTo(path: string, replace = true): void {
  markOwnMove(path);
  if (replace) location.replace(path);
  else location.assign(path);
}

export function runEffects(effects: PageEffect[], active: string[], routes: string[]): void {
  for (const e of effects) {
    if (!active.includes(e.id)) {
      // A switch the user may now turn on by hand (a snooze) is left alone.
      if (e.effect === "stopAutoplay") releaseSwitch(e.selector);
      continue;
    }
    if (e.effect === "shortsToWatch") {
      const target = shortsTarget(location.pathname);
      if (target) moveTo(target);
    } else if (e.effect === "stopAutoplay") {
      clickWhenOn(e.selector);
    } else if (e.effect === "selectTab" && routes.includes("home")) {
      clickOnce(e.selector);
    } else if (e.effect === "loopMedia") {
      loopMedia(e.selector);
    }
  }
}

/** Same-site redirect to the subscriptions page, on home routes only. Bundled path. */
export function subscriptionsRedirect(site: PageSite, view: View, routes: string[]): void {
  if (!view.subsFirst || !site.subscriptionsPath || !routes.includes("home")) return;
  const target = site.subscriptionsPath;
  if (`${location.pathname}${location.search}` !== target) moveTo(target);
}
