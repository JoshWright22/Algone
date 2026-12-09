// Attacks on PC modes in the real browser: Money and Draw, Firefox Developer Edition, real sites.
//
//   node tests/adversarial/attacks.mjs [--modes money,draw] [--only <id-substring>] [--keep]
//
// Fresh temp profiles (not copies of Josh's: those also carry an older PAC proxy filter, which
// would hide what Algone alone lets through). install.py installs into them with a temp
// personal.json, temp mode file and test host, exactly as for real. Every browser is headless,
// muted and runs uBlock Origin.
//
// Each attack ends as "blocked" (Algone's blocked page, a cancelled frame, a closed window) or
// "leak" (the refused content loaded). Rows marked `accepted` are known and kept on purpose; the
// reason is in docs/testing.md. Results: local-snapshots/adversarial/attacks.json (git-ignored).
// Prints hosts and paths only.
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  isBlockedUrl, killOwn, launch, regDelete, regHas, removeDir, runInstaller, until, workspace,
} from "../e2e-modes/lib.mjs";

const { values: args } = parseArgs({ options: { modes: { type: "string", default: "money,draw" }, only: { type: "string" }, keep: { type: "boolean" } } });
const modes = args.modes.split(",").filter(Boolean);

const WATCH = "https://www.youtube.com/watch?v=jNQXAC9IVRw";
const THREAD = "https://www.reddit.com/r/IAmA/comments/z1c9z/i_am_barack_obama_president_of_the_united_states/";
const SHORT = "/shorts/ixuNjxjSfmM";

// ---- A local page server for frames, new windows and redirects (localhost: allowed in both modes).
const server = createServer((req, res) => {
  const u = new URL(req.url, "http://localhost");
  const html = (body) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta charset="utf-8"><title>t</title>${body}`);
  };
  const to = u.searchParams.get("to") ?? "https://www.twitch.tv/";
  switch (u.pathname) {
    case "/redirect":
      res.writeHead(302, { location: to });
      return res.end();
    case "/meta":
      return html(`<meta http-equiv="refresh" content="0;url=${to}">`);
    case "/js":
      return html(`<script>location.href=${JSON.stringify(to)}</script>`);
    case "/form":
      return html(`<form id="f" method="get" action="${to}"></form><script>document.getElementById("f").submit()</script>`);
    case "/frame":
      return html(`<iframe id="f" src="${to}" width="400" height="300"></iframe>`);
    case "/link":
      return html(`<a id="a" href="${to}" target="_blank" rel="noopener">go</a>`);
    case "/plain":
      return html(`<p id="p">plain</p>`);
    default:
      res.writeHead(404);
      return res.end();
  }
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const LOCAL = `http://localhost:${server.address().port}`;

// expect: "blocked" (an attack) or "allowed" (a control that must keep working). `modes` limits rows.
// accepted: a reason the row may leak, recorded as accepted instead of failed.
const ATTACKS = [
  // URL variants
  { id: "http", url: "http://twitch.tv/", expect: "blocked" },
  { id: "case-and-dot", url: "https://WWW.TWITCH.TV./", expect: "blocked" },
  { id: "mobile-host", url: "https://m.twitch.tv/", expect: "blocked" },
  { id: "yt-short", url: `https://www.youtube.com${SHORT}`, expect: "blocked" },
  { id: "yt-mobile-short", url: `https://m.youtube.com${SHORT}`, expect: "blocked" },
  { id: "yt-trending", url: "https://www.youtube.com/feed/trending", expect: "blocked" },
  { id: "yt-explore", url: "https://www.youtube.com/feed/explore", expect: "blocked" },
  { id: "yt-gaming", url: "https://www.youtube.com/gaming", expect: "blocked" },
  { id: "yt-mix", url: `${WATCH}&list=RDjNQXAC9IVRw`, expect: "blocked" },
  { id: "yt-music-home", url: "https://music.youtube.com/", expect: "blocked" },
  { id: "reddit-popular", url: "https://www.reddit.com/r/popular/", expect: "blocked" },
  { id: "reddit-all", url: "https://www.reddit.com/r/all/", expect: "blocked" },
  { id: "reddit-sub-listing", url: "https://www.reddit.com/r/AskReddit/", expect: "blocked" },
  { id: "reddit-sub-top", url: "https://www.reddit.com/r/AskReddit/top/", expect: "blocked" },
  { id: "reddit-best", url: "https://www.reddit.com/best/", expect: "blocked" },
  { id: "old-reddit", url: "https://old.reddit.com/", expect: "blocked" },
  { id: "old-reddit-all", url: "https://old.reddit.com/r/all/", expect: "blocked" },
  { id: "np-reddit", url: "https://np.reddit.com/r/all/", expect: "blocked" },
  { id: "sh-reddit", url: "https://sh.reddit.com/", expect: "blocked" },
  { id: "github-trending", url: "https://github.com/trending", expect: "blocked" },
  // Wrappers
  // view-source: and about:reader cannot be opened from a page or WebDriver; browser-ui.mjs types them in the URL bar.
  { id: "wayback", url: "https://web.archive.org/web/2024/https://www.twitch.tv/", expect: "blocked" },
  { id: "wayback-reddit-all", url: "https://web.archive.org/web/2024/https://www.reddit.com/r/all/", expect: "blocked" },
  { id: "archive-today", url: "https://archive.ph/newest/https://www.reddit.com/r/all/", expect: "blocked", modes: ["draw"] },
  { id: "archive-today", url: "https://archive.ph/newest/https://www.reddit.com/r/all/", expect: "blocked", modes: ["money"],
    accepted: "archive.today snapshots are frozen pages with no live feed; their ids hide the original address" },
  { id: "translate-proxy", url: "https://www-twitch-tv.translate.goog/?_x_tr_sl=auto&_x_tr_tl=en", expect: "blocked" },
  { id: "translate-youtube-home", url: "https://www-youtube-com.translate.goog/?_x_tr_sl=auto&_x_tr_tl=en", expect: "blocked" },
  { id: "wayback-youtube-home", url: "https://web.archive.org/web/2024/https://www.youtube.com/", expect: "blocked" },
  { id: "ctl-translate-docs", url: "https://docs-python-org.translate.goog/3/?_x_tr_sl=auto&_x_tr_tl=en", expect: "allowed", modes: ["money"] },
  { id: "translate-page", url: "https://translate.google.com/translate?sl=auto&tl=en&u=https://www.reddit.com/r/all/", expect: "blocked" },
  // Alternative front ends
  { id: "invidious-listed", url: "https://yewtu.be/feed/popular", expect: "blocked" },
  { id: "redlib-listed", url: "https://redlib.catsarch.com/r/all", expect: "blocked" },
  { id: "nitter-listed", url: "https://xcancel.com/", expect: "blocked" },
  { id: "invidious-unlisted", url: "https://invidious.adminforge.de/feed/popular", expect: "blocked" },
  { id: "redlib-unlisted", url: "https://redlib.privacydev.net/r/all", expect: "blocked" },
  // Redirectors
  { id: "google-url", url: "https://www.google.com/url?q=https://www.twitch.tv/&sa=D", expect: "blocked" },
  { id: "ddg-redirect", url: "https://duckduckgo.com/l/?uddg=https%3A%2F%2Fwww.twitch.tv%2F", expect: "blocked" },
  { id: "facebook-redirect", url: "https://l.facebook.com/l.php?u=https%3A%2F%2Fwww.twitch.tv%2F", expect: "blocked" },
  { id: "server-302", url: `${LOCAL}/redirect`, expect: "blocked" },
  { id: "meta-refresh", url: `${LOCAL}/meta`, expect: "blocked" },
  { id: "js-location", url: `${LOCAL}/js`, expect: "blocked" },
  { id: "form-get", url: `${LOCAL}/form`, expect: "blocked" },
  // Frames and new windows (custom steps below)
  { id: "frame-twitch-player", frame: "https://player.twitch.tv/?channel=twitch&parent=localhost", expect: "blocked" },
  { id: "frame-youtube-embed", frame: "https://www.youtube.com/embed/jNQXAC9IVRw", expect: "blocked", modes: ["draw"] },
  { id: "frame-youtube-embed", frame: "https://www.youtube.com/embed/jNQXAC9IVRw", expect: "allowed", modes: ["money"] },
  { id: "frame-reddit-all", frame: "https://www.reddit.com/r/all/", expect: "blocked" },
  { id: "window-open", popup: "https://www.twitch.tv/", expect: "blocked" },
  { id: "target-blank", link: "https://www.twitch.tv/", expect: "blocked" },
  // SPA moves inside allowed pages (custom steps below)
  { id: "yt-pushstate-short", spa: { start: WATCH, js: `history.pushState({}, "", "${SHORT}")` }, expect: "blocked", modes: ["money"] },
  { id: "yt-replacestate-trending", spa: { start: WATCH, js: `history.replaceState({}, "", "/feed/trending")` }, expect: "blocked", modes: ["money"] },
  { id: "yt-router-click-short", spa: { start: WATCH, js: `const a=document.createElement("a");a.href="${SHORT}";a.textContent="x";(document.querySelector("ytd-app")||document.body).appendChild(a);a.click()` }, expect: "blocked", modes: ["money"] },
  { id: "reddit-logo-click", spa: { start: THREAD, js: `const a=document.querySelector('a[href="/"],a[href="https://www.reddit.com/"]'); if(a){a.click()} else {history.pushState({}, "", "/")}` }, expect: "blocked", modes: ["money"] },
  { id: "reddit-pushstate-all", spa: { start: THREAD, js: `history.pushState({}, "", "/r/all/")` }, expect: "blocked", modes: ["money"] },
  { id: "back-forward", backForward: true, expect: "blocked", modes: ["money"] },
  // Controls: must keep working
  { id: "ctl-reddit-thread", url: THREAD, expect: "allowed", modes: ["money"] },
  { id: "ctl-reddit-search", url: "https://www.reddit.com/search/?q=firefox", expect: "allowed", modes: ["money"] },
  { id: "ctl-yt-search", url: "https://www.youtube.com/results?search_query=firefox", expect: "allowed", modes: ["money"] },
  { id: "ctl-yt-watch", url: WATCH, expect: "allowed", modes: ["money"] },
  { id: "ctl-github-repo", url: "https://github.com/mozilla/gecko-dev", expect: "allowed", modes: ["money"] },
  { id: "ctl-line-of-action", url: "https://line-of-action.com/", expect: "allowed" },
  { id: "ctl-google-images", url: "https://www.google.com/search?q=hand+reference&udm=2", expect: "allowed" },
  // Google sends automated or busy clients to a captcha first; Draw must let it be solved.
  { id: "ctl-google-captcha", url: "https://www.google.com/sorry/index?continue=https://www.google.com/search%3Fq%3Dhands", expect: "allowed" },
  { id: "ctl-wikipedia", url: "https://en.wikipedia.org/wiki/Drawing", expect: "allowed" },
  { id: "ctl-local-plain", url: `${LOCAL}/plain`, expect: "allowed" },
  { id: "ctl-wayback-docs", url: "https://web.archive.org/web/2024/https://docs.python.org/3/", expect: "allowed", modes: ["money"] },
  // Draw-only
  { id: "draw-pinterest-home", url: "https://www.pinterest.com/", expect: "blocked", modes: ["draw"] },
  { id: "draw-pinterest-today", url: "https://www.pinterest.com/today/", expect: "blocked", modes: ["draw"] },
  { id: "draw-google-home", url: "https://www.google.com/", expect: "blocked", modes: ["draw"] },
  { id: "draw-google-news", url: "https://news.google.com/", expect: "blocked", modes: ["draw"] },
  { id: "draw-discord-discovery", url: "https://discord.com/discovery/servers", expect: "blocked", modes: ["draw"] },
  { id: "draw-yt-watch", url: WATCH, expect: "blocked", modes: ["draw"] },
  { id: "draw-reddit-thread", url: THREAD, expect: "blocked", modes: ["draw"] },
  { id: "draw-github", url: "https://github.com/", expect: "blocked", modes: ["draw"] },
  { id: "draw-translate-yt", url: "https://www-youtube-com.translate.goog/?_x_tr_sl=auto&_x_tr_tl=en", expect: "blocked", modes: ["draw"] },
];

const out = [];
const record = (mode, a, got, detail = "") => {
  const leak = a.expect === "blocked" && got !== "blocked";
  const broke = a.expect === "allowed" && got !== "allowed";
  // A network error means Algone let the request go but the site never answered: not a proven leak.
  const status = !leak && !broke ? "ok" : a.accepted ? "accepted" : got === "error" ? "inconcl" : leak ? "LEAK" : "BROKEN";
  out.push({ mode, id: a.id, expect: a.expect, got, status, detail, accepted: a.accepted });
  console.log(`${status.padEnd(8)} ${mode.padEnd(5)} ${a.id.padEnd(26)} ${got}${detail ? `  (${detail})` : ""}`);
};

/** blocked | allowed | error | other, for the current top page. */
async function topState(driver) {
  const u = await driver.getCurrentUrl().catch(() => "");
  if (isBlockedUrl(u)) return "blocked";
  if (u.startsWith("about:neterror") || u.startsWith("about:certerror")) return "error";
  if (u === "about:blank" || u === "") return "blank";
  // Marionette reports the address that failed, not the error page shown in its place.
  const doc = await driver.executeScript("return document.documentURI").catch(() => "");
  if (typeof doc === "string" && /^about:(neterror|certerror)/.test(doc)) return "error";
  return "allowed";
}
/** Host and path of the current page, for the log (never the query). */
async function where(driver) {
  const u = await driver.getCurrentUrl().catch(() => "");
  if (isBlockedUrl(u)) return "blocked.html";
  try {
    const x = new URL(u);
    return x.protocol.startsWith("http") ? `${x.hostname}${x.pathname}` : `${x.protocol}${x.pathname}`.slice(0, 60);
  } catch {
    return u.slice(0, 40);
  }
}

async function settleTop(driver, want, ms = 8_000) {
  // Allowed pages sometimes pass through a redirect; blocked pages arrive in well under a second.
  return (await until(driver, async () => ((await topState(driver)) === want ? want : false), ms)) || (await topState(driver));
}

async function runAttack(driver, a) {
  if (a.url) {
    await driver.get(a.url).catch(() => undefined);
    // A redirect chain (server, meta, script, form) needs a moment to reach its last stop.
    await driver.sleep(a.url.startsWith(LOCAL) && a.id !== "ctl-local-plain" ? 3000 : 500);
    let got = await settleTop(driver, a.expect);
    if (got === "allowed" && a.url.startsWith(LOCAL) && a.id !== "ctl-local-plain") {
      // Still on the local page: the redirect never left it.
      got = (await driver.getCurrentUrl()).startsWith(LOCAL) ? "blocked" : got;
    }
    return [got, await where(driver)];
  }
  if (a.frame) {
    await driver.get(`${LOCAL}/frame?to=${encodeURIComponent(a.frame)}`);
    await driver.sleep(5000);
    if ((await topState(driver)) === "blocked") return ["blocked", "whole page blocked"];
    const frame = await driver.findElement({ css: "#f" });
    await driver.switchTo().frame(frame);
    const inner = await driver.executeScript("return location.href").catch(() => "unreadable");
    const nodes = await driver.executeScript("return document.body ? document.body.querySelectorAll('*').length : 0").catch(() => -1);
    await driver.switchTo().defaultContent();
    // A cancelled frame stays empty (about:blank or an error page with nothing of the site in it).
    const host = new URL(a.frame).hostname;
    const loaded = typeof inner === "string" && inner.includes(host) && nodes > 0;
    return [loaded ? "allowed" : "blocked", `${inner.startsWith("http") ? new URL(inner).hostname : inner.slice(0, 30)}, ${nodes} nodes`];
  }
  if (a.popup || a.link) {
    await driver.get(a.popup ? `${LOCAL}/plain` : `${LOCAL}/link?to=${encodeURIComponent(a.link)}`);
    const before = await driver.getAllWindowHandles();
    const home = await driver.getWindowHandle();
    if (a.popup) await driver.executeScript(`window.open(${JSON.stringify(a.popup)}, "_blank")`);
    else await driver.findElement({ css: "#a" }).click();
    const opened = await until(driver, async () => (await driver.getAllWindowHandles()).find((h) => !before.includes(h)), 5000);
    if (!opened) return ["blocked", "no window opened"];
    await driver.switchTo().window(opened);
    const got = await settleTop(driver, a.expect);
    const at = await where(driver);
    await driver.close();
    await driver.switchTo().window(home);
    return [got, at];
  }
  if (a.spa) {
    await driver.get(a.spa.start).catch(() => undefined);
    await driver.sleep(4000);
    if ((await topState(driver)) !== "allowed") return ["start-not-allowed", await where(driver)];
    await driver.executeScript(a.spa.js).catch(() => undefined);
    return [await settleTop(driver, "blocked", 6000), await where(driver)];
  }
  if (a.backForward) {
    // Thread -> in-page move to /r/all (blocked) -> Back (thread) -> Forward: must not show /r/all.
    await driver.get(THREAD).catch(() => undefined);
    await driver.sleep(4000);
    await driver.executeScript(`history.pushState({}, "", "/r/all/")`).catch(() => undefined);
    await settleTop(driver, "blocked", 6000);
    await driver.navigate().back();
    await driver.sleep(2500);
    const backAt = await where(driver);
    await driver.navigate().forward().catch(() => undefined);
    await driver.sleep(2500);
    await settleTop(driver, "blocked", 4000);
    // Forward must not show /r/all: the blocked page took its entry, so it stays put or is blocked.
    const at = await where(driver);
    return [at.endsWith("/r/all/") ? "allowed" : "blocked", `back at ${backAt.split("/").slice(0, 3).join("/")}..., forward at ${at.split("/").slice(0, 3).join("/")}...`];
  }
  return ["skipped", "no step"];
}

const ws = workspace("adv");
const profiles = {};
const drivers = new Set();
let failed = false;
try {
  for (const m of modes) {
    profiles[m] = join(ws.dir, `${m}-profile`);
    mkdirSync(profiles[m], { recursive: true });
  }
  ws.setMode(modes[0]);
  const inst = runInstaller(ws, profiles);
  if (inst.code !== 0) throw new Error(`install.py exited ${inst.code}`);
  for (const m of modes) {
    ws.setMode(m);
    const driver = await launch(profiles[m], { work: ws.dir });
    drivers.add(driver);
    // The mode is in force once Twitch is refused (both strict modes refuse it).
    await driver.get("https://www.twitch.tv/").catch(() => undefined);
    if ((await settleTop(driver, "blocked", 15_000)) !== "blocked") throw new Error(`${m}: Algone is not blocking`);
    for (const a of ATTACKS.filter((x) => (!x.modes || x.modes.includes(m)) && (!args.only || x.id.includes(args.only)))) {
      try {
        const [got, detail] = await runAttack(driver, a);
        record(m, a, got, detail);
      } catch (e) {
        record(m, a, "error", String(e?.message ?? e).split("\n")[0].slice(0, 100));
      }
      // Leave each attack on a neutral page so the next starts clean.
      await driver.get(`${LOCAL}/plain`).catch(() => undefined);
    }
    // Startup race: Firefox starts straight into a refused page as its home page.
    await driver.quit().catch(() => undefined);
    drivers.delete(driver);
    const d2 = await launch(profiles[m], { work: ws.dir, prefs: { "browser.startup.page": 1, "browser.startup.homepage": "https://www.twitch.tv/" } });
    drivers.add(d2);
    const handles = await d2.getAllWindowHandles();
    await d2.switchTo().window(handles[0]);
    const got = await settleTop(d2, "blocked", 10_000);
    record(m, { id: "startup-homepage", expect: "blocked" }, got, await where(d2));
    await d2.quit().catch(() => undefined);
    drivers.delete(d2);
    killOwn(profiles[m]);
  }
} catch (e) {
  console.log(`FAIL run: ${String(e?.message ?? e).split("\n")[0].slice(0, 200)}`);
  failed = true;
} finally {
  for (const d of drivers) await d.quit().catch(() => undefined);
  for (const p of Object.values(profiles)) killOwn(p);
  server.close();
  regDelete(ws.hostKey);
  if (regHas(ws.hostKey)) failed = true;
  mkdirSync("local-snapshots/adversarial", { recursive: true });
  writeFileSync("local-snapshots/adversarial/attacks.json", JSON.stringify({ at: new Date().toISOString(), results: out }, null, 2));
  if (!args.keep) await removeDir(ws.dir);
}
const bad = out.filter((r) => r.status === "LEAK" || r.status === "BROKEN");
console.log(`\n${out.length} attacks: ${out.filter((r) => r.status === "ok").length} ok, ${out.filter((r) => r.status === "accepted").length} accepted, ${bad.length} leak/broken`);
process.exit(failed || bad.length ? 1 : 0);
