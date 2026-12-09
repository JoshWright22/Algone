// False-positive hunt for Algone inside YouTube embed frames: on real pages that embed a
// YouTube player (a local page, a docs page, a news/blog page), the video must play, its
// controls and full screen must work, nothing outside the player may change, and Algone must
// log no errors. Each page is opened without Algone and with it; the run with Algone must do
// everything the plain run did. Pages without an embed must be untouched.
// Chromium (Playwright). Muted, with uBlock Origin (tests/live/browsers.mjs). Prints hosts only.
//
//   node apps/extension/scripts/build.mjs --target chrome,firefox --test --out-dir apps/extension/dist-test
//   node tests/live/embeds.mjs
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { chromiumArgs, MUTED_ARGS } from "./browsers.mjs";
import { FRAME_PLAY_BUTTONS, startFrameHost } from "./checks.mjs";

const EXT = resolve("apps/extension/dist-test/chrome");
if (!existsSync(EXT)) {
  console.error("Build first: node apps/extension/scripts/build.mjs --target chrome,firefox --test --out-dir apps/extension/dist-test");
  process.exit(2);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isEmbed = (u) => /^https:\/\/www\.youtube(-nocookie)?\.com\/embed\//.test(u);

const frameHost = await startFrameHost();
const PAGES = [
  { name: "local page, youtube.com embed", url: frameHost.url("https://www.youtube.com/embed/aqz-KE-bpKQ") },
  { name: "local page, youtube-nocookie embed", url: frameHost.url("https://www.youtube-nocookie.com/embed/aqz-KE-bpKQ") },
  { name: "docs page (player demo)", url: "https://developers.google.com/youtube/youtube_player_demo" },
  { name: "news/blog page", url: "https://blog.youtube/news-and-events/" },
];
const NO_EMBED = ["https://example.com/", "https://en.wikipedia.org/wiki/Web_browser"];

async function launch(withAlgone) {
  const probe = await chromium.launch({ channel: "chromium", headless: true, args: MUTED_ARGS });
  const userAgent = (await (await probe.newPage()).evaluate(() => navigator.userAgent)).replace("HeadlessChrome", "Chrome");
  await probe.close();
  const dir = mkdtempSync(join(tmpdir(), "algone-embeds-"));
  const ctx = await chromium.launchPersistentContext(dir, {
    channel: "chromium", headless: true, viewport: { width: 1366, height: 900 }, userAgent, locale: "en-US",
    args: await chromiumArgs(withAlgone ? EXT : undefined),
  });
  await sleep(5000);
  for (const p of ctx.pages()) if (p.url().startsWith("chrome-extension://")) await p.close().catch(() => {});
  ctx.dir = dir;
  return ctx;
}

/** The host page's own state, to compare before and after (Algone must never touch it). */
const HOST_STATE = () => ({
  algoneAttrs: document.querySelectorAll("[data-algone-show],[data-algone-route],[data-algone-panel],[data-algone-moved]").length
    + (document.documentElement.hasAttribute("data-algone-show") ? 1 : 0),
  frames: [...document.querySelectorAll("iframe")].map((f) => {
    const r = f.getBoundingClientRect();
    return `${Math.round(r.width)}x${Math.round(r.height)}`;
  }).join(","),
  bodyChildren: document.body?.children.length ?? 0,
});

const VIDEO = () => {
  const v = document.querySelector("video");
  return v ? { t: v.currentTime, paused: v.paused, muted: v.muted, ended: v.ended } : null;
};

async function findEmbed(page) {
  for (let i = 0; i < 20; i++) {
    const f = page.frames().find((fr) => isEmbed(fr.url()));
    if (f) return f;
    await page.evaluate(() => window.scrollBy(0, 400)).catch(() => {});
    await sleep(800);
  }
  return null;
}

async function checkPage(ctx, spec, withAlgone) {
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => {
    if (m.type() === "error" && /algone|chrome-extension:/i.test(`${m.text()} ${m.location()?.url ?? ""}`)) errors.push(m.text().slice(0, 120));
  });
  page.on("pageerror", (e) => {
    if (/algone|chrome-extension:/i.test(`${e.message} ${e.stack ?? ""}`)) errors.push(e.message.slice(0, 120));
  });
  const r = { page: spec.name, withAlgone, checks: {} };
  try {
    await page.goto(spec.url, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await sleep(3000);
    const frame = await findEmbed(page);
    if (!frame) {
      r.checks.embed = "none found";
      return r;
    }
    const el = await frame.frameElement();
    await el.scrollIntoViewIfNeeded().catch(() => {});
    await sleep(2500);
    const hostBefore = await page.evaluate(HOST_STATE);
    r.checks.algoneInFrame = await frame.evaluate(() => document.documentElement.getAttribute("data-algone-route")).catch(() => null);
    // Play with a real click.
    const play = await frame.$(FRAME_PLAY_BUTTONS);
    if (play) await play.click({ timeout: 8_000 }).catch(() => el.click({ timeout: 8_000 }).catch(() => {}));
    else await el.click({ timeout: 8_000 }).catch(() => {});
    await sleep(6000);
    const v1 = await frame.evaluate(VIDEO).catch(() => null);
    r.checks.plays = !!v1 && !v1.paused && v1.t > 1;
    r.checks.unmuted = !!v1 && !v1.muted;
    const box = await el.boundingBox();
    // Shows the player's controls the way a mouse user does: move over the player.
    const wake = async () => {
      if (!box) return;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 3);
      await page.mouse.move(box.x + box.width / 2 + 12, box.y + box.height / 3 + 12);
      await sleep(400);
    };
    const press = async (selector) => {
      await wake();
      const b = await frame.$(selector);
      if (!b) return false;
      await b.click({ timeout: 5_000 }).catch(() => b.click({ force: true, timeout: 5_000 }));
      return true;
    };
    // Which controls a viewer can see (by label), to compare with the plain run.
    await wake();
    r.controls = await frame.evaluate(() => [...new Set([...document.querySelectorAll("button, [role=button]")]
      .filter((b) => b.getClientRects().length && b.getBoundingClientRect().width > 20)
      .map((b) => (b.getAttribute("aria-label") ?? b.getAttribute("title") ?? "").replace(/\(.*\)|\d+/g, "").trim())
      .filter(Boolean))].sort());
    // Pause and play with the player's button.
    const PLAY_PAUSE = ".player-control-play-pause-icon, .ytp-play-button";
    await press(PLAY_PAUSE);
    await sleep(1000);
    const v2 = await frame.evaluate(VIDEO).catch(() => null);
    r.checks.pauseButton = !!v2 && v2.paused;
    await press(PLAY_PAUSE);
    await sleep(1500);
    const v3 = await frame.evaluate(VIDEO).catch(() => null);
    r.checks.playButton = !!v3 && !v3.paused;
    // Fast forward 10 s with the player's own button.
    const t0 = v3?.t ?? 0;
    await press('button[aria-label^="Fast forward"], .ytp-fast-forward-button');
    await sleep(800);
    const v4 = await frame.evaluate(VIDEO).catch(() => null);
    r.checks.seekButton = !!v4 && v4.t >= t0 + 7;
    // Mute and unmute.
    await press(".ytdVolumeControlsMuteIconButton, .ytp-mute-button");
    await sleep(500);
    r.checks.muteButton = await frame.evaluate(() => document.querySelector("video")?.muted === true).catch(() => false);
    await press(".ytdVolumeControlsMuteIconButton, .ytp-mute-button");
    await sleep(500);
    // Settings open.
    const textBefore = await frame.evaluate(() => document.body.innerText.length).catch(() => 0);
    await press(".player-settings-icon, .ytp-settings-button");
    await sleep(1000);
    r.checks.settingsMenu = await frame.evaluate((n) => /quality|speed|captions|subtitles/i.test(document.body.innerText) && document.body.innerText.length > n, textBefore).catch(() => false);
    await page.keyboard.press("Escape");
    await sleep(500);
    // Full screen and back.
    await press(".fullscreen-icon, .ytp-fullscreen-button");
    await sleep(1500);
    r.checks.fullscreen = await frame.evaluate(() => !!document.fullscreenElement).catch(() => false);
    const vfs = await frame.evaluate(VIDEO).catch(() => null);
    r.checks.playsInFullscreen = !!vfs && !vfs.paused;
    await frame.evaluate(() => document.exitFullscreen?.().catch(() => {})).catch(() => {});
    await sleep(1000);
    r.checks.fullscreenExit = await frame.evaluate(() => !document.fullscreenElement).catch(() => false);
    const vEnd = await frame.evaluate(VIDEO).catch(() => null);
    r.checks.stillPlaying = !!vEnd && !vEnd.paused;
    const hostAfter = await page.evaluate(HOST_STATE);
    r.checks.hostUntouched = hostAfter.algoneAttrs === 0 && hostAfter.frames === hostBefore.frames;
    r.checks.algoneErrors = errors.length ? errors : 0;
  } catch (e) {
    r.error = String(e).split("\n")[0].slice(0, 160);
  } finally {
    await page.close().catch(() => {});
  }
  return r;
}

const results = [];
const plain = await launch(false);
const ext = await launch(true);
try {
  for (const spec of PAGES) {
    const a = await checkPage(plain, spec, false);
    const b = await checkPage(ext, spec, true);
    results.push(a, b);
    console.log(`${spec.name}`);
    for (const [k, v] of Object.entries(b.checks)) {
      const base = a.checks[k];
      const regress = k !== "algoneInFrame" && base === true && v !== true;
      console.log(`  ${regress ? "FALSE POSITIVE" : "ok            "} ${k}: plain=${JSON.stringify(base)} algone=${JSON.stringify(v)}`);
    }
    const missing = (a.controls ?? []).filter((c) => !(b.controls ?? []).includes(c));
    console.log(`  controls hidden by Algone: ${missing.length ? missing.join(", ") : "none"} (plain: ${(a.controls ?? []).join(", ")})`);
    if (a.error || b.error) console.log(`  error: plain=${a.error ?? "-"} algone=${b.error ?? "-"}`);
  }
  for (const url of NO_EMBED) {
    const page = await ext.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => {});
    await sleep(3000);
    const s = await page.evaluate(HOST_STATE).catch(() => null);
    const ok = !!s && s.algoneAttrs === 0;
    results.push({ page: new URL(url).host, withAlgone: true, checks: { untouched: ok } });
    console.log(`${new URL(url).host} (no embed): ${ok ? "ok, untouched" : "FALSE POSITIVE: Algone touched it"}`);
    await page.close();
  }
} finally {
  await plain.close();
  await ext.close();
  rmSync(plain.dir, { recursive: true, force: true });
  rmSync(ext.dir, { recursive: true, force: true });
  await frameHost.close();
}
mkdirSync("local-snapshots/embeds", { recursive: true });
writeFileSync("local-snapshots/embeds/chromium.json", JSON.stringify(results, null, 2));
