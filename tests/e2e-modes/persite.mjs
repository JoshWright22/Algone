// Per-site check (Josh 12/08): Fun mode on a copy of the installed fun profile, LOGGED OUT.
// copyProfile never copies sign-ins (Josh was logged out on 12/08 after runs on signed-in copies), so
// items that need an account come out "inconclusive not-signed-in". Check those by hand.
//
//   node tests/e2e-modes/persite.mjs [--sites youtube,reddit] [--keep] [--reuse <workspace>] [--explore]
//
// The fun profile is copied to a temp workspace, install.py runs on the copy (temp personal.json, temp
// mode file set to "fun", test host), and Developer Edition starts headless on it, muted, with uBlock
// Origin. Then, per site, what Algone must remove is checked gone (hidden or unreachable) and what it
// must keep is checked working, using the selectors in packages/rules/sites/<site>.json plus a few
// structural ones for signed-in parts the rule files do not cover.
//
// Read and navigate only: nothing is posted, followed, liked, joined or changed. Prints path names and
// pass/fail only; never addresses with ids, titles, names or page text. The table goes to
// local-snapshots/e2e-modes/persite.json (git-ignored). --keep leaves the workspace for --reuse.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadSites } from "../live/sites.mjs";
import {
  copyProfile, EXT_ID, KEY_ROOT, addonEntry, killOwn, launch, outcome, pathOf, realSetup, regDelete, regHas,
  removeDir, results, runInstaller, workspace,
} from "./lib.mjs";

const { values: args } = parseArgs({
  options: {
    sites: { type: "string", default: "youtube,reddit,twitch,discord,x,instagram,tiktok" },
    keep: { type: "boolean" },
    reuse: { type: "string" },
    explore: { type: "boolean" },
    wait: { type: "string", default: "7000" },
  },
});
const WAIT = Number(args.wait);
const R = results("persite");
const RULES = Object.fromEntries(loadSites().map((s) => [s.id, s]));
const scrub = (s) => String(s ?? "").replaceAll(process.env.USERPROFILE ?? "\u0000", "~").split("\n")[0].slice(0, 160);

export const ITEMS = {
  gone: ["feed", "recommendations", "autoplay", "shorts", "explore", "forYou"],
  works: ["search", "directLink", "subscriptions", "messages", "comments", "ownProfile"],
};

// ---------------------------------------------------------------------------------------------
// Page helpers. Everything returned from the page is a state word, a count or a boolean, except
// hrefOf, whose value is used for navigation only and never printed or saved.

// In the page: "hidden" means CSS hides it (display: none on it or an ancestor, or visibility: hidden,
// which is how Algone hides and parks feeds); "empty" means it exists unhidden but has no box yet
// (not rendered, display: contents with nothing inside); "visible" means a box of real size that is
// not parked off-screen to the left. Scrolled out of view still counts as visible.
const VIS = `
  const cssHidden = (e) => {
    for (let n = e; n && n.nodeType === 1; n = n.parentElement) if (getComputedStyle(n).display === "none") return true;
    return getComputedStyle(e).visibility === "hidden";
  };
  const box = (e) => {
    let r = e.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) { const g = document.createRange(); g.selectNodeContents(e); r = g.getBoundingClientRect(); }
    return r.width > 1 && r.height > 1 && r.right > 0;
  };
  const word = (e) => (cssHidden(e) ? "hidden" : box(e) ? "visible" : "empty");
`;

/** missing | hidden | empty | visible for each selector (the best word over all its matches). */
async function states(driver, selectors) {
  return driver.executeScript(`${VIS}
    const out = {};
    for (const s of arguments[0]) {
      let els = [];
      try { els = [...document.querySelectorAll(s)]; } catch { out[s] = "invalid"; continue; }
      if (!els.length) { out[s] = "missing"; continue; }
      const words = els.slice(0, 200).map(word);
      out[s] = ["visible", "empty", "hidden"].find((w) => words.includes(w));
    }
    return out;
  `, selectors);
}

/** One word for a list of selectors: visible if any is, else hidden if any exists, else missing. */
async function combined(driver, selectors) {
  const v = Object.values(await states(driver, selectors));
  return ["visible", "empty", "hidden"].find((w) => v.includes(w)) ?? "missing";
}

const visibleCount = (driver, selector) => driver.executeScript(`${VIS}
  let n = 0;
  try { for (const e of document.querySelectorAll(arguments[0])) if (word(e) === "visible") n++; } catch {}
  return n;
`, selector);

const algoneRan = (driver) => driver.executeScript(`return document.documentElement.hasAttribute("data-algone-show")`);

/** The href of the first element matching, resolved; null if none. Never printed. */
const hrefOf = (driver, selector) => driver.executeScript(`
  try { const a = document.querySelector(arguments[0]); return a && a.href ? a.href : null; } catch { return null; }
`, selector);

/** Clicks the first visible match; true if it clicked. Only used on account-menu toggles. */
const clickFirst = (driver, selector) => driver.executeScript(`
  try {
    for (const e of document.querySelectorAll(arguments[0])) {
      const r = e.getBoundingClientRect();
      if (r.width > 1 && r.height > 1) { e.click(); return true; }
    }
  } catch {}
  return false;
`, selector);

/** Playing, visible, audible-or-not video elements. */
const playingVideos = (driver) => driver.executeScript(`
  let n = 0;
  for (const v of document.querySelectorAll("video")) {
    const r = v.getBoundingClientRect();
    if (!v.paused && !v.ended && v.readyState > 2 && r.width > 1 && r.height > 1 && r.right > 0 && r.bottom > 0) n++;
  }
  return n;
`);

const scrollDown = (driver, times = 3) => driver.executeScript(`
  return new Promise((done) => { let i = 0; const t = setInterval(() => { window.scrollBy(0, 900); if (++i >= arguments[0]) { clearInterval(t); done(true); } }, 700); });
`, times);

/** Structural census for --explore: site-defined test ids only, no text, no names, no hrefs. */
const census = (driver) => driver.executeScript(`
  const keep = (v) => /^[A-Za-z][A-Za-z_-]{1,40}$/.test(v) && !/Container-|Avatar-|-[a-z0-9]{6,}$/.test(v);
  const out = {};
  for (const attr of ["data-testid", "data-e2e", "data-a-target", "data-test-selector"]) {
    const vals = new Set();
    for (const e of document.querySelectorAll("[" + attr + "]")) {
      const r = e.getBoundingClientRect();
      const v = e.getAttribute(attr);
      if (keep(v) && r.width > 1 && r.height > 1) vals.add(v);
    }
    if (vals.size) out[attr] = [...vals].slice(0, 80).join(" ");
  }
  const tags = {};
  for (const e of document.querySelectorAll("body *")) if (e.tagName.includes("-")) tags[e.tagName.toLowerCase()] = (tags[e.tagName.toLowerCase()] ?? 0) + 1;
  out.customTags = Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 40).map(([t, n]) => t + ":" + n).join(" ");
  return out;
`);

// Session cookies that mean "signed in", per site (Discord keeps its token in site storage, so the
// page decides there). Only presence is read, never a value.
const AUTH_COOKIES = {
  youtube: [["youtube.com", "SID"], ["youtube.com", "LOGIN_INFO"]],
  reddit: [["reddit.com", "reddit_session"]],
  twitch: [["twitch.tv", "auth-token"]],
  x: [["x.com", "auth_token"]],
  instagram: [["instagram.com", "sessionid"]],
  tiktok: [["tiktok.com", "sessionid"], ["tiktok.com", "sid_tt"]],
};

/** { site: true|false } from a private copy of the profile copy's cookie database (closed profile). */
function cookieSignIns(profile, work) {
  const dir = join(work, "cookie-check");
  mkdirSync(dir, { recursive: true });
  for (const f of ["cookies.sqlite", "cookies.sqlite-wal"]) {
    if (existsSync(join(profile, f))) copyFileSync(join(profile, f), join(dir, f));
  }
  const code = [
    "import json, sqlite3, sys",
    "c = sqlite3.connect(sys.argv[1])",
    "want = json.loads(sys.argv[2])",
    "out = {s: any(c.execute('select 1 from moz_cookies where (host = ? or host like ?) and name = ? limit 1', (h, '%.' + h, n)).fetchone() for h, n in pairs) for s, pairs in want.items()}",
    "print(json.dumps(out))",
  ].join("\n");
  const r = spawnSync("py", ["-3.12", "-I", "-c", code, join(dir, "cookies.sqlite"), JSON.stringify(AUTH_COOKIES)], { encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  try {
    return JSON.parse(r.stdout);
  } catch {
    return {};
  }
}

// ---------------------------------------------------------------------------------------------
// The per-site context: opens pages and turns element states into pass / fail / inconclusive.

function siteContext(driver, siteId, auth = {}) {
  const rule = RULES[siteId];
  const host = rule.hosts[0];
  const cell = {};
  const notes = [];
  let page = { path: "", wall: false, ran: false, blocked: false };
  const ctx = {
    rule,
    cell,
    notes,
    driver,
    signedIn: null,
    auth: auth[siteId],
    async open(target, { wait = WAIT, scroll = 0, label = "" } = {}) {
      const url = target.startsWith("http") ? target : `https://${host}${target}`;
      await driver.get(url).catch(() => undefined);
      await driver.sleep(wait);
      if (scroll) {
        await scrollDown(driver, scroll).catch(() => undefined);
        await driver.sleep(1500);
      }
      const where = await outcome(driver, host.replace(/^www\./, "")).catch(() => "other");
      const walls = rule.walls?.length ? await states(driver, rule.walls) : {};
      const realPath = await pathOf(driver).catch(() => "?");
      page = {
        // Pages reached through a found link (own profile, a DM) carry names or ids: shown by label only.
        path: label && realPath !== "blocked.html" ? label : realPath,
        realPath,
        blocked: where === "blocked",
        offsite: where.startsWith("other"),
        wall: Object.values(walls).some((v) => v !== "missing" && v !== "invalid"),
        ran: await algoneRan(driver).catch(() => false),
      };
      if (args.explore) {
        console.log(`  [${siteId}] ${target.startsWith("http") ? "(link)" : target.split("?")[0]} -> ${label || page.path} ran=${page.ran} wall=${page.wall} blocked=${page.blocked}`);
        const c = await census(driver).catch(() => ({}));
        for (const [k, v] of Object.entries(c)) console.log(`      ${k}: ${v}`);
      }
      return page;
    },
    page: () => page,
    el: (id) => {
      const e = rule.elements.find((x) => x.id === id);
      if (!e) throw new Error(`${siteId} has no element ${id}`);
      return e;
    },
    set(item, result, reason = "", detail = "") {
      // Keep the worst result when an item is checked on several pages.
      const rank = { fail: 3, inconclusive: 2, pass: 1, "n/a": 0 };
      const prev = cell[item];
      if (!prev || rank[result] > rank[prev.result]) cell[item] = { result, reason, detail };
    },
    /**
     * GONE check on the current page: every listed element's selectors must be hidden or missing,
     * at least one must exist hidden (proof the rule matched), and `content` (the items themselves)
     * must not be visible.
     */
    async gone(item, ids, { content, allowMissing = false, needsLogin = false } = {}) {
      if (needsLogin && ctx.signedIn === false) return ctx.set(item, "inconclusive", "not-signed-in");
      if (page.blocked) return ctx.set(item, "pass", "blocked");
      if (page.wall) return ctx.set(item, "inconclusive", "login-wall");
      if (!page.ran) return ctx.set(item, "fail", "algone-not-run");
      const seen = {};
      for (const id of ids) seen[id] = await states(driver, ctx.el(id).selectors);
      const visible = Object.entries(seen).filter(([, s]) => Object.values(s).includes("visible"));
      const items = content ? await visibleCount(driver, content) : 0;
      if (visible.length) {
        const [id, s] = visible[0];
        const sel = Object.entries(s).find(([, v]) => v === "visible")[0];
        return ctx.set(item, "fail", "visible", `${page.path}: ${id} selector ${sel}`);
      }
      if (items) return ctx.set(item, "fail", "items-visible", `${page.path}: ${items} x ${content} visible; rule selectors ${JSON.stringify(seen)}`);
      const anyHidden = Object.values(seen).some((s) => Object.values(s).includes("hidden"));
      const anyEmpty = Object.values(seen).some((s) => Object.values(s).includes("empty"));
      if (anyHidden || allowMissing) return ctx.set(item, "pass", anyHidden ? "hidden" : "absent", page.path);
      if (anyEmpty) return ctx.set(item, "inconclusive", "not-rendered", `${page.path}: ${ids.join(",")}`);
      return ctx.set(item, "inconclusive", "selector-missing", `${page.path}: ${ids.join(",")}`);
    },
    /** WORKS check: one of `selectors` visible on the current page (at least `min` of `count`). */
    async works(item, selectors, { count, min = 1, needsLogin = false } = {}) {
      if (needsLogin && ctx.signedIn === false) return ctx.set(item, "inconclusive", "not-signed-in");
      if (page.blocked) return ctx.set(item, "fail", "blocked", page.path);
      if (page.offsite) return ctx.set(item, "inconclusive", "offsite", page.path);
      if (page.wall) return ctx.set(item, "inconclusive", needsLogin ? "not-signed-in" : "login-wall");
      const s = await states(driver, selectors);
      const v = Object.values(s);
      const word = ["visible", "hidden", "empty"].find((w) => v.includes(w)) ?? "missing";
      if (word === "hidden") return ctx.set(item, "fail", "hidden", `${page.path}: ${JSON.stringify(s)}`);
      if (word === "empty") return ctx.set(item, "inconclusive", "not-rendered", `${page.path}: ${JSON.stringify(s)}`);
      if (word === "missing") return ctx.set(item, "inconclusive", "selector-missing", `${page.path}: ${selectors.join(" | ")}`);
      if (count) {
        const n = await visibleCount(driver, count);
        if (n < min) {
          const exists = await combined(driver, [count]);
          return ctx.set(item, exists === "hidden" ? "fail" : "inconclusive", exists === "hidden" ? "items-hidden" : "no-items", `${page.path}: ${count} ${exists}`);
        }
      }
      return ctx.set(item, "pass", "", page.path);
    },
    /** Opens a link found on the page (never printed). Returns false when there is none. */
    async follow(selector, { suffix = "", sameHost = true, label = "(found link)", wait = WAIT } = {}) {
      const href = await hrefOf(driver, selector);
      if (!href) return false;
      const u = new URL(href);
      if (sameHost && !u.hostname.endsWith(host.replace(/^www\./, ""))) return false;
      await ctx.open(`${u.origin}${u.pathname.replace(/\/$/, "")}${suffix}`, { label, wait });
      return true;
    },
  };
  return ctx;
}

// ---------------------------------------------------------------------------------------------
// The sites. Each fills ctx.cell[item] for every item in ITEMS; items a site has no such thing for
// are "n/a".

const SITES = {
  async youtube(ctx) {
    const d = ctx.driver;
    await ctx.open("/");
    ctx.signedIn = ctx.auth ?? ((await combined(d, ["button#avatar-btn", "#avatar-btn"])) !== "missing" ? true : null);
    await ctx.gone("feed", ["home"], { content: 'ytd-browse[page-subtype="home"] ytd-rich-item-renderer' });
    await ctx.gone("shorts", ["shortsNav", "shortsShelf"], { allowMissing: true });
    await ctx.gone("explore", ["exploreNav"], { allowMissing: true });
    await ctx.works("search", ["yt-searchbox", "ytd-searchbox", 'input[name="search_query"]']);
    // Watch page opened directly: the player works; sidebar, end screens and autoplay are gone.
    await ctx.open("/watch?v=jNQXAC9IVRw");
    await ctx.works("directLink", ["#movie_player video", "video.html5-main-video", "#movie_player"]);
    await ctx.gone("recommendations", ["sidebar", "endScreens"], { content: "#secondary ytd-compact-video-renderer, #secondary yt-lockup-view-model" });
    // Autoplay: Algone turns the autonav toggle off (stopAutoplay) and hides it.
    const autoOn = await combined(d, ['.ytp-autonav-toggle-button[aria-checked="true"]']);
    if (autoOn !== "missing") ctx.set("autoplay", "fail", "autonav-on", ctx.page().path);
    else await ctx.gone("autoplay", ["autoplay"], { allowMissing: true });
    await ctx.open("/watch?v=jNQXAC9IVRw", { scroll: 4 });
    await ctx.works("comments", ["ytd-comments#comments", "ytd-comments"], { count: "ytd-comment-thread-renderer" });
    await ctx.gone("recommendations", ["sidebar"], { content: "#secondary ytd-compact-video-renderer, #secondary yt-lockup-view-model", allowMissing: true });
    // A Short opened directly plays as a normal watch page (shortsToWatch), never in the swipe feed.
    await ctx.open("/shorts/ixuNjxjSfmM");
    if (ctx.page().path === "/watch") ctx.set("shorts", "pass", "redirected", "/shorts -> /watch");
    else await ctx.gone("shorts", ["shortsPlayer"]);
    await ctx.open("/feed/trending");
    if (/^\/feed\/(trending|explore)/.test(ctx.page().path)) await ctx.gone("explore", ["trending"]);
    else ctx.set("explore", "pass", "unreachable", `/feed/trending -> ${ctx.page().path}`);
    await ctx.open("/results?search_query=music");
    await ctx.works("search", ["ytd-search ytd-video-renderer", "ytd-video-renderer"], { count: "ytd-video-renderer" });
    await ctx.gone("shorts", ["shortsShelf"], { allowMissing: true });
    // Signed in: subscriptions page and own channel from the avatar menu.
    await ctx.open("/feed/subscriptions");
    await ctx.works("subscriptions", ['ytd-browse[page-subtype="subscriptions"]'], { count: 'ytd-browse[page-subtype="subscriptions"] ytd-rich-item-renderer', needsLogin: true });
    if (ctx.signedIn) {
      await ctx.open("/");
      await clickFirst(d, "button#avatar-btn, #avatar-btn");
      await d.sleep(2000);
      const menu = 'ytd-active-account-header-renderer a[href^="/@"], ytd-active-account-header-renderer a[href*="/channel/"], ytd-multi-page-menu-renderer a[href^="/@"], ytd-multi-page-menu-renderer a[href*="/channel/"]';
      if (await ctx.follow(menu, { label: "(own channel)" })) await ctx.works("ownProfile", ['ytd-browse[page-subtype="channels"]', "yt-page-header-renderer", "#page-header"]);
      else ctx.set("ownProfile", "inconclusive", "selector-missing", "avatar menu has no channel link");
    } else ctx.set("ownProfile", "inconclusive", "not-signed-in");
    ctx.set("messages", "n/a", "no-dms-on-site");
    ctx.set("forYou", "n/a");
  },

  async reddit(ctx) {
    const d = ctx.driver;
    await ctx.open("/");
    ctx.signedIn = ctx.auth ?? ((await combined(d, ["#expand-user-drawer-button"])) !== "missing" ? true : null);
    await ctx.gone("feed", ["home"], { content: "shreddit-feed shreddit-post" });
    await ctx.gone("recommendations", ["rightRail"], { allowMissing: true });
    await ctx.gone("explore", ["popularNav", "trending"], { allowMissing: true });
    await ctx.open("/r/popular/");
    await ctx.gone("explore", ["popular"], { content: "shreddit-feed shreddit-post" });
    await ctx.open("/explore/");
    if (ctx.page().path.startsWith("/explore")) await ctx.gone("explore", ["explore"]);
    else ctx.set("explore", "pass", "unreachable", `/explore -> ${ctx.page().path}`);
    await ctx.open("/r/programming/");
    await ctx.works("search", ["reddit-search-large", "faceplate-search-input", 'input[name="q"]']);
    await ctx.works("subscriptions", ["left-nav-communities-controller", 'reddit-sidebar-nav a[href^="/r/"]'], { needsLogin: true });
    await ctx.works("messages", ["#header-action-item-chat-button", 'a[href*="chat.reddit.com"]', 'a[href^="/chat"]', 'faceplate-tracker[noun="chat"]'], { needsLogin: true });
    await ctx.open("/search/?q=programming");
    await ctx.works("search", ['main a[href*="/comments/"]', 'a[href*="/comments/"]'], { count: 'a[href*="/comments/"]' });
    const thread = "/r/IAmA/comments/z1c9z/i_am_barack_obama_president_of_the_united_states/";
    await ctx.open(thread);
    await ctx.works("directLink", ["shreddit-post"]);
    await ctx.open(thread, { scroll: 2 });
    await ctx.works("comments", ["shreddit-comment-tree"], { count: "shreddit-comment" });
    await ctx.gone("recommendations", ["rightRail", "relatedAnswers"], { allowMissing: true });
    if (ctx.signedIn) {
      await ctx.open("/r/programming/");
      await clickFirst(d, "#expand-user-drawer-button");
      await d.sleep(2000);
      if (await ctx.follow('#user-drawer-content a[href^="/user/"], a[href^="/user/"]', { label: "(own profile)" })) await ctx.works("ownProfile", ["#main-content", "shreddit-profile-header", "main"]);
      else ctx.set("ownProfile", "inconclusive", "selector-missing", "user drawer has no profile link");
    } else ctx.set("ownProfile", "inconclusive", "not-signed-in");
    for (const i of ["autoplay", "shorts", "forYou"]) ctx.set(i, "n/a");
  },

  async twitch(ctx) {
    const d = ctx.driver;
    await ctx.open("/");
    ctx.signedIn = ctx.auth ?? ((await combined(d, ['[data-a-target="user-menu-toggle"]'])) !== "missing" ? true : null);
    await ctx.gone("feed", ["home"], { content: '[data-a-target="front-page-carousel"] video' });
    await ctx.gone("recommendations", ["recommended"]);
    await ctx.gone("explore", ["browseNav"], { allowMissing: true });
    // Autoplay: the front-page carousel player (the one that played an ad at Josh) must be hidden.
    const carousel = await combined(d, ['[data-a-target="front-page-carousel"] [data-a-target="video-player"]', '[data-a-target="front-page-carousel"] video']);
    const playing = await playingVideos(d);
    if (carousel === "visible" || playing) ctx.set("autoplay", "fail", carousel === "visible" ? "carousel-visible" : "video-playing", "/");
    else ctx.set("autoplay", "pass", carousel, "/");
    await ctx.works("search", ['[data-a-target="tray-search-input"]']);
    await ctx.works("messages", ['[data-a-target="whisper-box-button"]'], { needsLogin: true });
    await ctx.open("/directory");
    await ctx.gone("explore", ["browse"]);
    await ctx.open("/search?term=music");
    await ctx.works("search", ['main a[href^="/"]'], { count: 'main a[href^="/"]', min: 3 });
    await ctx.open("/monstercat");
    await ctx.works("directLink", ['[data-a-target="video-player"]']);
    await ctx.works("comments", [".chat-shell", '[data-a-target="chat-scroller"]']);
    await ctx.open("/directory/following");
    await ctx.works("subscriptions", ['[data-a-target="root-scroller"]'], { count: 'main a[href^="/"]', min: 3, needsLogin: true });
    if (ctx.signedIn) {
      await clickFirst(d, '[data-a-target="user-menu-toggle"]');
      await d.sleep(1500);
      if (await ctx.follow('a[data-a-target="channel-dropdown-link"]', { label: "(own channel)" })) await ctx.works("ownProfile", ['[data-a-target="video-player"]', "main"]);
      else ctx.set("ownProfile", "inconclusive", "selector-missing", "user menu has no channel link");
    } else ctx.set("ownProfile", "inconclusive", "not-signed-in");
    for (const i of ["shorts", "forYou"]) ctx.set(i, "n/a");
  },

  async discord(ctx) {
    const d = ctx.driver;
    await ctx.open("/channels/@me", { wait: WAIT + 5000 });
    ctx.signedIn = ctx.page().wall ? false : (await combined(d, ['[data-list-id="guildsnav"]'])) !== "missing" ? true : null;
    const p = (label) => ctx.rule.protected.find((x) => x.label.startsWith(label)).selector;
    if (ctx.signedIn) {
      await ctx.gone("feed", ["serverUnreads", "serverBadges"], { allowMissing: true });
      await ctx.gone("recommendations", ["discover", "activeNow", "nitroShopQuests"], { allowMissing: true });
      await ctx.works("search", [p("Find or start")]);
      await ctx.works("subscriptions", [p("Server icons")]);
      await ctx.works("messages", [p("Direct message list")]);
      await ctx.works("messages", [p("Friends list")]);
      await ctx.works("ownProfile", [p("User settings")]);
      // A DM opened by its own address: composer and message search there.
      if (await ctx.follow('nav[class*="privateChannels_"] a[href^="/channels/@me/"]', { label: "(a DM)", wait: WAIT + 3000 })) {
        await ctx.works("directLink", [p("Message composer")]);
        await ctx.works("search", [p("Message search")]);
      } else ctx.set("directLink", "inconclusive", "no-dms");
      await ctx.open("/discovery", { wait: WAIT + 3000 });
      if (/^\/(guild-)?discovery/.test(ctx.page().path)) await ctx.gone("explore", ["discoverPages"]);
      else ctx.set("explore", "pass", "unreachable", `/discovery -> ${ctx.page().path}`);
    } else {
      for (const i of ["feed", "recommendations", "explore", "search", "subscriptions", "messages", "ownProfile", "directLink"]) ctx.set(i, "inconclusive", "not-signed-in");
    }
    for (const i of ["autoplay", "shorts", "forYou", "comments"]) ctx.set(i, "n/a");
  },

  async x(ctx) {
    const d = ctx.driver;
    const TABS = '[data-testid="primaryColumn"] [role="tablist"] [role="tab"]';
    const tabState = () => d.executeScript(`return [...document.querySelectorAll(arguments[0])].map((t) => t.getAttribute("aria-selected") === "true")`, TABS);
    await ctx.open("/home", { wait: WAIT + 5000 });
    ctx.signedIn = ctx.auth ?? ((await combined(d, ['a[data-testid="AppTabBar_Profile_Link"]'])) !== "missing" ? true : null);
    if (ctx.signedIn) {
      await ctx.gone("feed", ["forYou"], { content: '[data-testid="primaryColumn"] [data-testid="tweet"]' });
      // For you is the first tab; Algone's selectTab effect should leave it for the next one.
      const tabs = await tabState();
      if (!tabs.length) ctx.set("forYou", "inconclusive", "selector-missing", "/home tablist");
      else ctx.set("forYou", tabs[0] ? "fail" : "pass", tabs[0] ? "for-you-selected" : "", `/home tabs selected=${tabs.map((t) => (t ? 1 : 0)).join("")}`);
      await ctx.gone("recommendations", ["whoToFollow"], { allowMissing: true });
      await ctx.gone("explore", ["exploreNav", "trends"], { allowMissing: true });
      await ctx.works("search", ['[data-testid="SearchBox_Search_Input"]']);
      await ctx.works("messages", ['a[data-testid="AppTabBar_DirectMessage_Link"]']);
      // Which tabs does Algone click? Trace script clicks while leaving /home and coming back in the app.
      await d.executeScript(`
        window.__algoneTabClicks = [];
        document.addEventListener("click", (e) => {
          const t = e.target.closest && e.target.closest('[role="tab"]');
          if (t && !e.isTrusted) window.__algoneTabClicks.push([...document.querySelectorAll(arguments[0])].indexOf(t));
        }, true);`, TABS);
      await d.executeScript(`document.querySelector('a[data-testid="AppTabBar_Explore_Link"]')?.click()`);
      await d.sleep(4000);
      await d.executeScript(`document.querySelector('a[data-testid="AppTabBar_Home_Link"]')?.click()`);
      await d.sleep(8000);
      const clicks = await d.executeScript("return window.__algoneTabClicks ?? null");
      const back = await tabState();
      if (clicks && back.length) {
        const prev = ctx.cell.forYou;
        const ok = !back[0] && prev?.result === "pass";
        ctx.cell.forYou = { result: ok ? "pass" : "fail", reason: ok ? "" : "for-you-selected", detail: `${prev?.detail ?? ""}; back on /home in the app: tabs=${back.map((t) => (t ? 1 : 0)).join("")}, tabs clicked by script (in order)=${clicks.join(",") || "none"}` };
      }
      // Following timeline: choose the second tab (as a person would) and posts must show.
      if (tabs.length > 1 && !tabs[1]) {
        await d.executeScript(`document.querySelectorAll(arguments[0])[1].click()`, TABS);
        await d.sleep(6000);
      }
      await ctx.works("subscriptions", ['[data-testid="primaryColumn"] [role="tablist"]'], { count: '[data-testid="primaryColumn"] [data-testid="tweet"]' });
      await ctx.open("/explore", { wait: WAIT + 2000 });
      await ctx.gone("explore", ["exploreFeed"]);
      await ctx.open("/search?q=firefox&src=typed_query", { wait: WAIT + 3000 });
      await ctx.works("search", ['[data-testid="primaryColumn"] [data-testid="tweet"]', '[data-testid="primaryColumn"] [data-testid="UserCell"]']);
      await ctx.open("/messages", { wait: WAIT + 3000 });
      await ctx.works("messages", ['[data-testid="primaryColumn"]', "main section", "main"]);
      await ctx.open("/home", { wait: WAIT + 2000 });
      if (await ctx.follow('a[data-testid="AppTabBar_Profile_Link"]', { label: "(own profile)", wait: WAIT + 3000 })) await ctx.works("ownProfile", ['[data-testid="UserName"]', '[data-testid="UserProfileHeader_Items"]']);
      else ctx.set("ownProfile", "inconclusive", "selector-missing", "profile link");
    } else {
      for (const i of ["feed", "forYou", "recommendations", "subscriptions", "messages", "ownProfile"]) ctx.set(i, "inconclusive", "not-signed-in");
      await ctx.open("/explore");
      await ctx.gone("explore", ["exploreFeed"]);
      await ctx.works("search", ['[data-testid="SearchBox_Search_Input"]']);
    }
    await ctx.open("/jack/status/20", { wait: WAIT + 3000 });
    await ctx.works("directLink", ['article[data-testid="tweet"]', '[data-testid="tweet"]']);
    await ctx.open("/jack/status/20", { wait: WAIT + 3000, scroll: 2 });
    await ctx.works("comments", ['[data-testid="primaryColumn"] [data-testid="tweet"]'], { count: '[data-testid="primaryColumn"] [data-testid="tweet"]', min: 2, needsLogin: true });
    for (const i of ["autoplay", "shorts"]) ctx.set(i, "n/a");
  },

  async instagram(ctx) {
    const d = ctx.driver;
    await ctx.open("/", { wait: WAIT + 2000 });
    ctx.signedIn = ctx.auth ?? (ctx.page().wall ? false : (await combined(d, ['a[href="/direct/inbox/"]'])) !== "missing" ? true : null);
    if (ctx.signedIn) {
      await ctx.gone("feed", ["home"], { content: "main article" });
      await ctx.gone("recommendations", ["suggestedUsers"], { allowMissing: true });
      await ctx.gone("shorts", ["reelsNav"]);
      await ctx.gone("explore", ["exploreNav"]);
      await ctx.works("messages", ['a[href="/direct/inbox/"]']);
      await ctx.works("search", ['a:has(svg[aria-label="Search"])', 'svg[aria-label="Search"]']);
      await ctx.works("subscriptions", ['main ul:has(button[aria-label*="Story"])', 'main [role="menu"]']);
      if (await ctx.follow('nav a[role="link"]:has(img[alt])[href^="/"]:not([href="/"]):not([href^="/direct"]):not([href^="/explore"]):not([href^="/reels"])', { label: "(own profile)" })) await ctx.works("ownProfile", ["main header", "header section"]);
      else ctx.set("ownProfile", "inconclusive", "selector-missing", "profile link");
      await ctx.open("/direct/inbox/", { wait: WAIT + 2000 });
      await ctx.works("messages", ['[role="main"]', "main"]);
    } else {
      for (const i of ["feed", "recommendations", "subscriptions", "messages", "ownProfile"]) ctx.set(i, "inconclusive", "not-signed-in");
      // Logged out, the search entry point is still in the nav when the page renders one.
      await ctx.works("search", ['a:has(svg[aria-label="Search"])', 'svg[aria-label="Search"]'], { needsLogin: true });
    }
    await ctx.open("/explore/");
    await ctx.gone("explore", ["explore"]);
    await ctx.open("/reels/");
    if (ctx.page().path.startsWith("/reels")) await ctx.gone("shorts", ["reels"]);
    else ctx.set("shorts", "pass", "unreachable", `/reels -> ${ctx.page().path}`);
    await ctx.open("/instagram/", { wait: WAIT + 2000 });
    if (await ctx.follow('main a[href*="/p/"]', { label: "(public post)" }) || await ctx.follow('main a[href*="/reel/"]', { label: "(public reel)" })) {
      await ctx.works("directLink", ["main article", "main img", "main video"]);
      await ctx.works("comments", ["main ul li", "article ul li"], { needsLogin: true });
      const playing = await playingVideos(d);
      ctx.set("autoplay", playing ? "fail" : "pass", playing ? "video-playing" : "", `${ctx.page().path} (browser blocks autoplay too)`);
    } else {
      ctx.set("directLink", "inconclusive", ctx.page().wall ? "login-wall" : "selector-missing");
      ctx.set("comments", "inconclusive", ctx.signedIn === false ? "not-signed-in" : "selector-missing");
    }
    if (!ctx.cell.autoplay) ctx.set("autoplay", "n/a");
    ctx.set("forYou", "n/a");
  },

  async tiktok(ctx) {
    const d = ctx.driver;
    const ITEM = '[data-e2e="recommend-list-item-container"]';
    await ctx.open("/", { wait: WAIT + 3000 });
    ctx.signedIn = ctx.auth ?? null;
    // Logged out, TikTok sometimes sends "/" to /explore; then the explore rule is what hides it.
    await ctx.gone("feed", ctx.page().path.startsWith("/explore") ? ["explore"] : ["forYou"], { content: ITEM });
    await ctx.gone("forYou", ["foryouNav"], { allowMissing: true });
    await ctx.gone("explore", ["exploreNav", "liveNav"], { allowMissing: true });
    const playing = await playingVideos(d);
    ctx.set("autoplay", playing ? "fail" : "pass", playing ? "video-playing" : "", "/ (browser blocks autoplay too)");
    await ctx.works("search", ['[data-e2e="nav-search"]']);
    await ctx.works("subscriptions", ['[data-e2e="nav-following"]']);
    await ctx.open("/explore");
    if (ctx.page().path.startsWith("/explore")) await ctx.gone("explore", ["explore"]);
    else ctx.set("explore", "pass", "unreachable", `/explore -> ${ctx.page().path}`);
    await ctx.open("/foryou");
    await ctx.gone("forYou", ["forYou"], { content: ITEM });
    await ctx.open("/search?q=cats", { wait: WAIT + 3000 });
    await ctx.works("search", ['[data-e2e="search_top-item"]', '[data-e2e="search-card-desc"]', '[data-e2e="search_video-item"]', '#main-content-general_search a[href*="/video/"]'], { needsLogin: ctx.signedIn === false });
    if (ctx.signedIn) {
      await ctx.open("/following", { wait: WAIT + 3000 });
      await ctx.works("subscriptions", ['[data-e2e="following-item"]', "#main-content-others_homepage", "main"]);
      await ctx.open("/messages", { wait: WAIT + 3000 });
      await ctx.works("messages", ['[data-e2e="message-list"]', '[data-e2e="chat-list-item"]', "#main-content-messages"]);
      await ctx.open("/");
      if (await ctx.follow('a[data-e2e="nav-profile"], [data-e2e="nav-profile"] a', { label: "(own profile)" })) await ctx.works("ownProfile", ['[data-e2e="user-page"]', '[data-e2e="user-title"]', '[data-e2e="user-post-item-list"]']);
      else ctx.set("ownProfile", "inconclusive", "selector-missing", "profile link");
    } else {
      for (const i of ["messages", "ownProfile"]) ctx.set(i, "inconclusive", "not-signed-in");
    }
    // A video opened by its address (TikTok's own embed-docs example): it plays, comments open,
    // and scrolling does not turn the page into the recommendation feed.
    await ctx.open("/@scout2015/video/6718335390845095173", { wait: WAIT + 3000 });
    await ctx.works("directLink", ['[data-e2e="feed-video"] video', "video"]);
    await clickFirst(d, '[data-e2e="comment-icon"]');
    await d.sleep(4000);
    await ctx.works("comments", ['[data-e2e="comment-level-1"]', '[data-e2e="comment-list"]', '[data-e2e="browse-comment-list"]', '[data-e2e="search-comment-container"]'], { needsLogin: ctx.signedIn === false });
    await scrollDown(d, 4).catch(() => undefined);
    await d.sleep(3000);
    const more = await visibleCount(d, ITEM);
    ctx.set("recommendations", more > 1 ? "fail" : "pass", more > 1 ? "items-visible" : "", `video page: ${more} x ${ITEM} visible after scrolling`);
    ctx.set("shorts", "n/a", "whole-site");
  },
};

// ---------------------------------------------------------------------------------------------

function printTable(table) {
  const cols = [...ITEMS.gone, ...ITEMS.works];
  const short = { pass: "pass", fail: "FAIL", inconclusive: "inc", "n/a": "-" };
  console.log(`\n${"site".padEnd(10)}${cols.map((c) => c.slice(0, 13).padEnd(14)).join("")}`);
  for (const [site, row] of Object.entries(table)) {
    const cells = cols.map((c) => {
      const v = row.items[c];
      const txt = v ? `${short[v.result]}${v.reason && v.result !== "pass" ? `:${v.reason}` : ""}` : "?";
      return txt.slice(0, 13).padEnd(14);
    });
    console.log(`${site.padEnd(10)}${cells.join("")}`);
  }
  console.log("\nDetails (fails and inconclusive):");
  for (const [site, row] of Object.entries(table)) {
    for (const [item, v] of Object.entries(row.items)) {
      if (v.result === "fail" || v.result === "inconclusive") console.log(`  ${site}.${item}: ${v.result} ${v.reason}${v.detail ? ` -- ${v.detail}` : ""}`);
    }
  }
}

const setup = realSetup();
let ws;
let profile;
let driver;
const table = {};
let auth = {};
try {
  if (args.reuse) {
    ws = JSON.parse(readFileSync(join(args.reuse, "ws.json"), "utf8"));
    ws.setMode = (mode) => writeFileSync(ws.modeFile, JSON.stringify({ mode, since: new Date().toISOString() }));
    profile = join(ws.dir, "fun-profile");
    if (!existsSync(profile)) throw new Error("--reuse workspace has no fun-profile");
    ws.setMode("fun");
    const inst = runInstaller(ws, { fun: profile }, { skipBuild: true });
    R.check("install.py on the reused copy exits 0", inst.code === 0, `exit ${inst.code}`);
  } else {
    ws = workspace("persite");
    profile = copyProfile(setup.profiles.fun, join(ws.dir, "fun-profile"));
    writeFileSync(join(ws.dir, "ws.json"), JSON.stringify({ dir: ws.dir, hostName: ws.hostName, hostKey: ws.hostKey, modeFile: ws.modeFile }));
    ws.setMode("fun");
    const inst = runInstaller(ws, { fun: profile });
    R.check("install.py on the fun copy exits 0", inst.code === 0, `exit ${inst.code}`);
    if (inst.code !== 0) console.log(inst.out.split("\n").slice(-6).map(scrub).join("\n"));
  }
  R.check("real mode host left alone (test host differs)", ws.hostName !== setup.realHost, ws.hostName);
  auth = cookieSignIns(profile, ws.dir);
  R.note("signed in (session cookie present)", Object.entries(auth).map(([s, v]) => `${s}=${v ? "yes" : "no"}`).join(" "));
  driver = await launch(profile, { work: ws.dir });
  R.check("uBlock Origin runs", ["profile", "temporary"].includes(driver.uboVia), driver.uboVia);
  const entry = addonEntry(profile, EXT_ID);
  R.check("Algone installed and active in the copy", entry?.active && !entry.userDisabled, entry ? `active=${entry.active}` : "missing");
  // geckodriver writes launch()'s prefs into the profile's user.js.
  let userJs = "";
  try {
    userJs = readFileSync(join(profile, "user.js"), "utf8");
  } catch {
    // Checked below.
  }
  R.check("browser started muted (media.volume_scale 0.0, autoplay blocked)", /media\.volume_scale", "0\.0"/.test(userJs) && /media\.autoplay\.default", 5/.test(userJs));
  await driver.sleep(3000);

  for (const site of args.sites.split(",").filter(Boolean)) {
    if (!SITES[site]) {
      R.note(`unknown site ${site}`);
      continue;
    }
    const ctx = siteContext(driver, site, auth);
    const t0 = Date.now();
    try {
      await SITES[site](ctx);
    } catch (e) {
      ctx.notes.push(`error: ${scrub(e?.message ?? e)}`);
    }
    for (const item of [...ITEMS.gone, ...ITEMS.works]) {
      if (!ctx.cell[item]) ctx.cell[item] = { result: "inconclusive", reason: "not-reached", detail: "" };
      if (ctx.signedIn === false && ITEMS.works.includes(item) && ctx.cell[item].result === "inconclusive" && ctx.cell[item].reason === "selector-missing") {
        ctx.cell[item].reason = "not-signed-in";
      }
    }
    table[site] = { signedIn: ctx.signedIn, seconds: Math.round((Date.now() - t0) / 1000), notes: ctx.notes, items: ctx.cell };
    console.log(`${site}: signed in=${ctx.signedIn} (${table[site].seconds} s)${ctx.notes.length ? ` ${ctx.notes.join("; ")}` : ""}`);
  }
} catch (e) {
  R.check("run finished without an error", false, scrub(e?.message ?? e));
} finally {
  if (driver) await driver.quit().catch(() => undefined);
  if (profile) killOwn(profile);
  if (ws && !args.keep) {
    regDelete(ws.hostKey ?? `${KEY_ROOT}\\${ws.hostName}`);
    R.check("test host key removed", !regHas(ws.hostKey));
  }
  printTable(table);
  const fails = Object.values(table).flatMap((r) => Object.values(r.items)).filter((v) => v.result === "fail").length;
  R.save({ table, fails });
  if (ws && !args.keep) R.check("profile copy deleted", await removeDir(ws.dir));
  else if (ws) R.note("workspace kept for --reuse", "temp folder");
}
process.exit(R.failed() || Object.values(table).some((r) => Object.values(r.items).some((v) => v.result === "fail")) ? 1 : 0);
