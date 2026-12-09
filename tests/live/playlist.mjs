// A playlist the user started keeps playing with Algone on: the autoplay switch Algone turns off
// is YouTube's "next suggested video", not the playlist. Opens a public playlist (found through
// search), plays the first item to its end, and checks that the next item of the same list
// starts, without Algone and with it. Chromium, logged out, muted, with uBlock Origin.
//
//   node tests/live/playlist.mjs
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { chromiumArgs, MUTED_ARGS } from "./browsers.mjs";

const EXT = resolve("apps/extension/dist-test/chrome");
if (!existsSync(EXT)) {
  console.error("Build first: node apps/extension/scripts/build.mjs --target chrome,firefox --test --out-dir apps/extension/dist-test");
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const probe = await chromium.launch({ channel: "chromium", headless: true, args: MUTED_ARGS });
const userAgent = (await (await probe.newPage()).evaluate(() => navigator.userAgent)).replace("HeadlessChrome", "Chrome");
await probe.close();

async function run(withAlgone, start) {
  const dir = mkdtempSync(join(tmpdir(), "algone-playlist-"));
  const ctx = await chromium.launchPersistentContext(dir, {
    channel: "chromium", headless: true, viewport: { width: 1366, height: 900 }, userAgent, locale: "en-US",
    args: await chromiumArgs(withAlgone ? EXT : undefined),
  });
  try {
    await sleep(5000);
    const page = await ctx.newPage();
    if (!start) {
      // Search filtered to playlists.
      await page.goto("https://www.youtube.com/results?search_query=blender+open+movie&sp=EgIQAw%253D%253D", { waitUntil: "domcontentloaded" });
      await page.locator("button:has-text('Accept all'), button:has-text('Reject all')").first().click({ timeout: 4000 }).catch(() => {});
      for (let i = 0; i < 15 && !start; i++) {
        await sleep(1000);
        start = await page.evaluate(() => {
          for (const a of document.querySelectorAll('a[href*="/watch?v="][href*="list="]')) {
            const u = new URL(a.href);
            if (u.searchParams.get("list")?.startsWith("PL")) return `https://www.youtube.com/watch?v=${u.searchParams.get("v")}&list=${u.searchParams.get("list")}`;
          }
          return null;
        });
      }
      if (!start) return { error: "no playlist found" };
    }
    await page.goto(start, { waitUntil: "domcontentloaded" });
    await sleep(5000);
    await page.click("#movie_player", { timeout: 8000 }).catch(() => {});
    await sleep(4000);
    const first = new URL(page.url()).searchParams.get("v");
    const list = new URL(page.url()).searchParams.get("list");
    const autoplayOn = await page.evaluate(() => document.querySelector(".ytp-autonav-toggle-button")?.getAttribute("aria-checked") ?? null);
    // Skip ads, then jump to two seconds before the end.
    for (let i = 0; i < 30; i++) {
      const ad = await page.evaluate(() => !!document.querySelector("#movie_player.ad-showing"));
      if (!ad) break;
      await page.click(".ytp-skip-ad-button, .ytp-ad-skip-button-modern", { timeout: 1000 }).catch(() => {});
      await sleep(1000);
    }
    await page.evaluate(() => {
      const v = document.querySelector("#movie_player video");
      if (v && v.duration) v.currentTime = v.duration - 6;
      v?.play();
    });
    let next = first;
    for (let i = 0; i < 50 && next === first; i++) {
      await sleep(1000);
      next = new URL(page.url()).searchParams.get("v");
      if (process.env.DEBUG && i % 4 === 0) {
        console.log(" ", i, await page.evaluate(() => {
          const v = document.querySelector("#movie_player video");
          return { t: v?.currentTime, d: v?.duration, paused: v?.paused, ended: v?.ended, ad: !!document.querySelector("#movie_player.ad-showing"),
            autonav: document.querySelector(".ytp-autonav-toggle-button")?.getAttribute("aria-checked"), panel: !!document.querySelector("[data-algone-panel]"),
            playlist: !!document.querySelector("ytd-playlist-panel-renderer"), cls: document.querySelector("#movie_player")?.className.split(" ").filter((c) => /ended|paused|playing|ad-/.test(c)).join(" ") };
        }));
      }
    }
    const sameList = new URL(page.url()).searchParams.get("list") === list;
    const panel = await page.evaluate(() => !!document.querySelector('iframe[data-algone-panel="ended"]'));
    return { start, first, advanced: next !== first && sameList, autoplaySwitch: autoplayOn, endedPanel: panel };
  } finally {
    await ctx.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const plain = await run(false);
console.log("plain:", { advanced: plain.advanced, autoplaySwitch: plain.autoplaySwitch, error: plain.error });
if (plain.start) {
  const algone = await run(true, plain.start);
  console.log("algone:", { advanced: algone.advanced, autoplaySwitch: algone.autoplaySwitch, endedPanel: algone.endedPanel, error: algone.error });
  const fp = plain.advanced && !algone.advanced;
  console.log(fp ? "FALSE POSITIVE: the playlist stopped with Algone" : plain.advanced ? "ok: the playlist moves on with Algone" : "inconclusive: the playlist did not move on without Algone either");
  process.exit(fp ? 1 : 0);
}
