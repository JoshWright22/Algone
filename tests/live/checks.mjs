// Shared by the Chromium (run.mjs) and Firefox (../firefox/live.mjs) live checks: which pages
// to open for a site, what to look for on each, and how to judge what was found.
import { createServer } from "node:http";
import { LEAKS, SIGNED_IN } from "./leaks.mjs";

/**
 * A neutral page that embeds another page in an iframe, as a news site embeds a YouTube player.
 * Served from localhost so the player sees a normal referring site (an embed opened on its own
 * shows YouTube's error 153). Returns the page address for a framed URL, and a close function.
 */
export async function startFrameHost() {
  const server = createServer((req, res) => {
    const src = new URL(req.url ?? "/", "http://localhost").searchParams.get("src") ?? "";
    if (!/^https:\/\/[a-z0-9.-]+\//.test(src)) {
      res.writeHead(404).end();
      return;
    }
    const safe = src.replace(/&/g, "&amp;").replace(/[<>"']/g, "");
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end(`<!doctype html><html><head><title>Embed host</title></head><body><h1>Embed host</h1>
<iframe id="algone-framed" width="960" height="540" src="${safe}" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe></body></html>`);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  return {
    url: (target) => `http://localhost:${port}/?src=${encodeURIComponent(target)}`,
    close: () => new Promise((r) => server.close(r)),
  };
}

/** What to click to start an embedded player: the cued overlay (2026 player) or the classic buttons. */
export const FRAME_PLAY_BUTTONS = ".ytmCuedOverlayPlayButton, .ytp-large-play-button, .ytp-cued-thumbnail-overlay, .ytp-play-button";

/**
 * The pages to open for one site and viewport. Probes, protected entries and leak checks
 * on the same page are merged, so each page loads once.
 */
export function planSite(site, { signedIn = false, viewport = "desktop" } = {}) {
  const pages = new Map();
  // A page with an action (playing the video to its end) is its own visit.
  const entry = (host, path, vp, action, frame = false) => {
    const key = `${vp} ${host}${path} ${action ?? ""}${frame ? " framed" : ""}`;
    if (!pages.has(key)) {
      pages.set(key, {
        host, path, viewport: vp, expect: [], needsLogin: false, protect: [], detectors: [], keep: [],
        scroll: false, action: undefined, frame,
      });
    }
    return pages.get(key);
  };
  for (const probe of site.probes) {
    if ((probe.viewport ?? "desktop") !== viewport) continue;
    if (!probe.live && !signedIn) continue;
    const e = entry(site.hosts[0], probe.path, viewport);
    for (const id of probe.expect) if (!e.expect.includes(id)) e.expect.push(id);
    e.needsLogin ||= !!probe.needsLogin;
  }
  if (viewport === "desktop") {
    for (const p of site.protected) {
      // An embed page is only ever seen framed by another site.
      const framed = !!site.embeds?.paths.some((e) => (e.endsWith("*") ? p.path.startsWith(e.slice(0, -1)) : p.path === e));
      entry(site.hosts[0], p.path, viewport, undefined, framed).protect.push(p);
    }
  }
  for (const leak of LEAKS[site.id] ?? []) {
    if ((leak.viewport ?? "desktop") !== viewport) continue;
    if (leak.signedIn && !signedIn) continue;
    const e = entry(leak.host ?? site.hosts[0], leak.path, viewport, leak.action, !!leak.frame);
    e.detectors.push(...(leak.hidden ?? []));
    e.keep.push(...(leak.keep ?? []));
    e.scroll ||= !!leak.scroll;
    e.action ??= leak.action;
  }
  return [...pages.values()];
}

/** Selector groups to read on a page: one entry per thing the judge needs. */
export function groupsFor(site, page, { signedIn = false } = {}) {
  const groups = { wall: site.walls ?? [] };
  if (signedIn && SIGNED_IN[site.id]) groups.signedIn = SIGNED_IN[site.id];
  for (const id of page.expect) groups[`el:${id}`] = site.elements.find((e) => e.id === id).selectors;
  page.protect.forEach((p, i) => (groups[`protect:${i}`] = [p.selector]));
  page.keep.forEach((k, i) => (groups[`keep:${i}`] = [k.selector]));
  page.detectors.forEach((d, i) => (groups[`leak:${i}`] = [d.selector]));
  return groups;
}

/**
 * Runs in the page. Must stay self-contained. For each group: how many elements match,
 * and how many of them can be seen.
 */
export const inspectInPage = (groups) => {
  const seen = (e) => {
    if (e.getClientRects().length === 0) return false;
    const r = e.getBoundingClientRect();
    return r.right > 0 && r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== "hidden";
  };
  // Where a leak sits: tag names and ids of its ancestors, which a repair can turn into a rule.
  const trace = (e) => {
    const parts = [];
    for (let n = e, i = 0; n && n !== document.body && i < 8; n = n.parentElement, i++) {
      const id = /^[A-Za-z][\w-]{0,30}$/.test(n.id) ? `#${n.id}` : "";
      parts.push(`${n.tagName.toLowerCase()}${id}`);
    }
    return parts.reverse().join(" > ");
  };
  const out = {};
  for (const [key, list] of Object.entries(groups)) {
    let found = 0;
    let shown = 0;
    let where;
    for (const s of list) {
      let els = [];
      try {
        els = [...document.querySelectorAll(s)];
      } catch {
        // An invalid selector matches nothing.
      }
      found += els.length;
      const visible = els.filter(seen);
      shown += visible.length;
      if (!where && visible.length && key.startsWith("leak:")) where = trace(visible[0]);
    }
    out[key] = where ? { found, shown, where } : { found, shown };
  }
  return out;
};

/** Runs in the page. Scrolls down and back so lazy sections (comments, shelves) load. */
export const scrollInPage = async () => {
  for (let i = 0; i < 5; i++) {
    window.scrollBy(0, 1200);
    await new Promise((r) => setTimeout(r, 900));
  }
  window.scrollTo(0, 0);
  await new Promise((r) => setTimeout(r, 600));
};

/** Runs in the page. Mutes every video before anything plays. */
export const muteInPage = () => {
  for (const v of document.querySelectorAll("video")) v.muted = true;
  document.querySelector("#movie_player")?.mute?.();
  return true;
};

/** What to click (a real click, so muted playback may start) before seekEndInPage. */
export const PLAY_BUTTONS = ".ytp-play-button";

/**
 * Runs in the page. Plays the last seconds of the main video, muted, so end screens and
 * autoplay can appear. Returns the page's path afterwards, or false when no video played.
 */
export const seekEndInPage = async () => {
  // An ad plays first for most viewers: skip it when allowed, or wait it out.
  for (let i = 0; i < 90 && document.querySelector(".ad-showing"); i++) {
    document.querySelector(".ytp-skip-ad-button, .ytp-ad-skip-button-modern")?.click();
    await new Promise((r) => setTimeout(r, 500));
  }
  const v = document.querySelector("video");
  if (!v) return false;
  const ready = () => Number.isFinite(v.duration) && v.duration > 0;
  for (let i = 0; i < 30 && !ready(); i++) await new Promise((r) => setTimeout(r, 500));
  if (!ready()) return false;
  v.muted = true;
  // The duration can turn non-finite while the player swaps sources, so every seek is checked.
  const seek = (t) => {
    if (Number.isFinite(t)) v.currentTime = Math.max(0, t);
  };
  seek(v.duration - 3);
  try {
    await v.play();
  } catch {
    // Autoplay can be refused; the end screen still shows once the time reaches the end.
    seek(v.duration);
  }
  await new Promise((r) => setTimeout(r, 7000));
  // Where the tab is now: autoplay into another video changes it.
  return location.pathname + location.search;
};

/**
 * Runs in the page. Plays the main video a few seconds, muted, then pauses it, so a paused
 * player's suggestions (an embedded player's "More videos") can appear. Returns the page's path,
 * or false when there is no video.
 */
export const pauseInPage = async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 90 && document.querySelector(".ad-showing"); i++) {
    document.querySelector(".ytp-skip-ad-button, .ytp-ad-skip-button-modern")?.click();
    await wait(500);
  }
  const v = document.querySelector("video");
  if (!v) return false;
  v.muted = true;
  for (let i = 0; i < 20 && v.paused; i++) {
    await v.play().catch(() => {});
    if (v.paused) await wait(500);
  }
  // Firefox's test profile refuses even muted autoplay; the click on the player already counts.
  if (!v.paused) await wait(3000);
  v.pause();
  await wait(3000);
  return location.pathname + location.search;
};

/** What each leak page "action" runs in the page, after a real click on the play button. */
export const ACTIONS = { seekEnd: seekEndInPage, pause: pauseInPage };

/** A page's actions in order: "action" is one name or a list ("pause", then "seekEnd"). */
export const actionsOf = (page) => [].concat(page.action ?? []);

/**
 * Turns what was read into an outcome for one page.
 * `plain` is the same page without Algone (Chromium only); without it, a feed that is
 * missing from the page counts as a broken selector.
 */
export function judgePage(site, page, ext, plain, { signedIn = false, after } = {}) {
  const base = plain ?? ext;
  if (base.wall?.found) return { outcome: "inconclusive", reasons: ["login or bot wall"] };
  if (signedIn && base.signedIn && !base.signedIn.found) {
    return { outcome: "inconclusive", reasons: ["not signed in"] };
  }
  const broken = [];
  const notes = [];
  for (const id of page.expect) {
    const k = `el:${id}`;
    if (!base[k].found) {
      if (page.needsLogin && !signedIn) return { outcome: "inconclusive", reasons: ["the feed needs a login"] };
      // Without a page loaded without Algone, an element whose effect moves the page away
      // from it (switching X to Following) may be gone because Algone worked.
      if (!plain && site.elements.find((e) => e.id === id)?.effect) {
        notes.push(`${id}: not on the page with Algone on (its effect may have removed it)`);
        continue;
      }
      broken.push(`${id}: no selector matches`);
      continue;
    }
    const el = site.elements.find((e) => e.id === id);
    if (el.class === "algorithmic" && ext[k].shown) broken.push(`${id}: still visible with Algone on`);
  }
  const mustShow = [
    ...page.protect.map((p, i) => [`protect:${i}`, p.label]),
    ...page.keep.map((p, i) => [`keep:${i}`, p.label]),
  ];
  for (const [k, label] of mustShow) {
    if (plain) {
      if (plain[k].shown && !ext[k].shown) broken.push(`${label}: hidden by Algone`);
    } else if (ext[k].found && !ext[k].shown) {
      broken.push(`${label}: hidden by Algone`);
    } else if (!ext[k].found) {
      notes.push(`${label}: not on the page`);
    }
  }
  page.detectors.forEach((d, i) => {
    const n = ext[`leak:${i}`].shown;
    if (n > (d.max ?? 0)) broken.push(`leak: ${d.label} (${n} visible, in ${ext[`leak:${i}`].where})`);
  });
  if (actionsOf(page).includes("seekEnd") && typeof after === "string") {
    const u = (p) => new URL(p, "https://x");
    const path = (p) => u(p).pathname.toLowerCase().replace(/\/+$/, "");
    if (u(after).searchParams.get("v") !== u(page.path).searchParams.get("v")) broken.push("leak: autoplay moved to another video");
    // A clip feed, a past broadcast or a raid moving on by itself to another page.
    else if (path(after) !== path(page.path)) broken.push("leak: the page moved on by itself to another page");
  }
  return { outcome: broken.length ? "broken" : "pass", reasons: [...broken, ...notes] };
}

/** One outcome per site from its pages: broken beats pass beats inconclusive. */
export function siteOutcome(list) {
  if (list.some((r) => r.outcome === "broken")) return "broken";
  if (list.some((r) => r.outcome === "pass")) return "pass";
  return list.length ? "inconclusive" : "not-checked";
}

/** Sites to check signed in when none are named: the ones used daily. */
export const SIGNED_IN_DEFAULT = ["youtube", "reddit", "twitch", "x", "instagram", "tiktok"];
