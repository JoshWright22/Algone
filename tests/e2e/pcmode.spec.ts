// The personal build's PC modes, in Chromium. Chromium has no native host here, so a
// test-only message sets the mode; the Firefox test (tests/firefox/pcmode.mjs) covers the host.
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, test as base, type Page } from "@playwright/test";
import { getStorage, isHiddenEl, routeFixtures, setStorage, type Harness } from "./harness";

const OUT = resolve("apps/extension/dist-test/personal");
const EXT = join(OUT, "chrome");
const THREAD = "/r/programming/comments/abc123/a_question/";
const THREAD_HTML = `<!doctype html><html><head><title>Thread</title></head><body><h1 id="thread">A thread</h1></body></html>`;
const SEARCH_HTML = `<!doctype html><html><body><h1 id="results">Results</h1></body></html>`;

const MONEY = { mode: "money", since: "2026-12-08T09:00:00Z", source: "host", task: "Send the invoice" };
const FUN = { mode: "fun", since: "2026-12-08T09:00:00Z", source: "host" };
const DRAW = { mode: "draw", since: "2026-12-08T09:00:00Z", source: "host" };

const test = base.extend<{ h: Harness }>({
  // eslint-disable-next-line no-empty-pattern
  h: async ({}, use) => {
    const context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "algone-pc-")), {
      channel: "chromium",
      headless: true,
      args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
      viewport: { width: 1280, height: 800 },
    });
    await routeFixtures(context, (url) => {
      if (url.hostname === "www.reddit.com" && url.pathname.includes("/comments/")) return THREAD_HTML;
      if (url.hostname === "www.reddit.com" && url.pathname.startsWith("/search")) return SEARCH_HTML;
      if (url.hostname === "www.youtube.com" && url.pathname === "/results") return SEARCH_HTML;
      return null;
    });
    let worker = context.serviceWorkers()[0];
    if (!worker) worker = await context.waitForEvent("serviceworker");
    const id = worker.url().split("/")[2]!;
    await worker.evaluate(async () => {
      for (let i = 0; i < 50; i++) {
        const s = await chrome.storage.local.get(["settings", "pc"]);
        if (s.settings && s.pc) return;
        await new Promise((r) => setTimeout(r, 50));
      }
    });
    await use({ context, worker, id });
    await context.close();
  },
});
const expect = test.expect;

test.beforeAll(() => {
  // Always a fresh personal test build, so the spec never runs stale code.
  execFileSync(process.execPath, [
    "apps/extension/scripts/build.mjs", "--target", "chrome", "--test", "--personal", "--out-dir", OUT,
  ], { stdio: "inherit" });
});

async function cmd(h: Harness, c: object): Promise<{ ok: boolean; error?: string; needsBarrier?: boolean }> {
  const page = await h.context.newPage();
  await page.goto(`chrome-extension://${h.id}/options.html`);
  const r = await page.evaluate((x) => chrome.runtime.sendMessage(x), c);
  await page.close();
  return r as { ok: boolean; error?: string; needsBarrier?: boolean };
}

async function setMode(h: Harness, pc: object | null): Promise<void> {
  const r = await cmd(h, { t: "testSetPc", pc });
  expect(r.ok).toBe(true);
}

async function open(page: Page, url: string): Promise<void> {
  // A blocked load is replaced by the blocked page, which interrupts the first navigation.
  await page.goto(url).catch(() => undefined);
}

async function onBlockedPage(page: Page): Promise<void> {
  // Polls the address: the refused navigation aborts, which a navigation wait would report as an error.
  await expect.poll(() => page.url(), { timeout: 10_000 }).toMatch(/\/blocked\.html\?url=/);
  await page.waitForLoadState("domcontentloaded");
  await page.locator("h1").waitFor();
}

test("the profile's fallback is stored at install, and the build has no welcome tab", async ({ h }) => {
  const pc = await getStorage(h, "pc");
  expect(pc).toEqual({ mode: "fun", since: "", source: "profile" });
  const pages = h.context.pages().map((p) => p.url());
  expect(pages.some((u) => u.includes("welcome.html"))).toBe(false);
});

test("Money mode sends Twitch to the blocked page, with the mode, the reason, the task and the address", async ({ h }) => {
  await setMode(h, MONEY);
  const page = await h.context.newPage();
  await open(page, "https://www.twitch.tv/");
  await onBlockedPage(page);
  await expect(page.locator("h1")).toHaveText("Blocked in Money mode");
  await expect(page.locator("#mode-line")).toHaveText("Mode: Money (from your PC)");
  await expect(page.locator("#why")).toHaveText("Money mode blocks this site.");
  await expect(page.locator("#task")).toHaveText("Task: Send the invoice");
  await expect(page.locator("#url")).toHaveText("https://www.twitch.tv/");
  // Twitch is blocked whole, so it gets no search box, and strict modes never get a way past.
  await expect(page.locator("#search")).toHaveCount(0);
  await expect(page.locator("#open")).toHaveCount(0);
  await expect(page.locator("#back")).toHaveText("Back");
});

test("Money mode: the Reddit front page is blocked with a Reddit search box, and a thread loads", async ({ h }) => {
  await setMode(h, MONEY);
  const page = await h.context.newPage();
  await open(page, "https://www.reddit.com/");
  await onBlockedPage(page);
  await expect(page.locator("#why")).toHaveText("Money mode blocks this page.");
  await page.locator("#search").fill("rust borrow checker");
  await page.locator("#search-form button").click();
  await page.waitForURL("https://www.reddit.com/search/?q=rust%20borrow%20checker");
  await expect(page.locator("#results")).toHaveText("Results");

  await page.goto(`https://www.reddit.com${THREAD}`);
  await page.waitForTimeout(800);
  expect(page.url()).toBe(`https://www.reddit.com${THREAD}`);
  await expect(page.locator("#thread")).toBeVisible();
});

test("Money mode: YouTube Trending is blocked and offers YouTube search, which the mode allows", async ({ h }) => {
  await setMode(h, MONEY);
  const page = await h.context.newPage();
  await open(page, "https://www.youtube.com/feed/trending");
  await onBlockedPage(page);
  await expect(page.locator("#search")).toHaveAttribute("placeholder", "Search YouTube");
  await page.locator("#search").fill("figure drawing");
  await page.keyboard.press("Enter");
  await page.waitForURL("https://www.youtube.com/results?search_query=figure%20drawing");
});

test("an in-page route change to a refused page never shows, and Back returns to the thread", async ({ h }) => {
  await setMode(h, MONEY);
  const page = await h.context.newPage();
  await page.addInitScript(() => {
    const log: string[] = [];
    (window as unknown as { __flash: string[] }).__flash = log;
    const check = () => {
      const feed = document.getElementById("feed");
      if (feed && getComputedStyle(document.documentElement).visibility !== "hidden") log.push("visible");
    };
    new MutationObserver(check).observe(document, { childList: true, subtree: true, attributes: true });
    const frame = () => {
      check();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  await page.goto(`https://www.reddit.com${THREAD}`);
  await expect(page.locator("#thread")).toBeVisible();
  const hiddenAtOnce = await page.evaluate(() => {
    history.pushState({}, "", "/r/popular/");
    const feed = document.createElement("div");
    feed.id = "feed";
    feed.textContent = "Popular posts";
    document.body.append(feed);
    return getComputedStyle(document.documentElement).visibility;
  });
  expect(hiddenAtOnce).toBe("hidden");
  const flash = await page.evaluate(() => (window as unknown as { __flash: string[] }).__flash);
  expect(flash).toEqual([]);
  await onBlockedPage(page);
  expect(decodeURIComponent(page.url())).toContain("url=https://www.reddit.com/r/popular/");
  await page.locator("#back").click();
  await page.waitForURL(`https://www.reddit.com${THREAD}`);
});

test("switching modes re-checks open tabs", async ({ h }) => {
  await setMode(h, FUN);
  const page = await h.context.newPage();
  await page.goto("https://www.twitch.tv/");
  await page.waitForTimeout(500);
  expect(page.url()).toBe("https://www.twitch.tv/");
  await setMode(h, MONEY);
  await onBlockedPage(page);
  // Back to Fun: the blocked page says so and offers the page again.
  await setMode(h, FUN);
  await expect(page.locator("h1")).toHaveText("This page is allowed now");
  await expect(page.locator("#open")).toHaveAttribute("href", "https://www.twitch.tv/");
});

test("Draw mode allows drawing references and blocks the rest", async ({ h }) => {
  await setMode(h, DRAW);
  const page = await h.context.newPage();
  await open(page, "https://www.youtube.com/");
  await onBlockedPage(page);
  await expect(page.locator("h1")).toHaveText("Blocked in Draw mode");
  // Draw blocks YouTube whole, so there is no YouTube search to offer.
  await expect(page.locator("#search")).toHaveCount(0);
});

test("strict modes keep every feed off, whatever the settings say", async ({ h }) => {
  const settings = await getStorage(h, "settings");
  settings.sites.youtube.enabled = false;
  await setStorage(h, { settings });
  await setMode(h, FUN);
  const page = await h.context.newPage();
  await page.goto("https://www.youtube.com/");
  await page.waitForTimeout(500);
  // Algone is off for YouTube in Fun mode, so the home feed shows.
  expect(await isHiddenEl(page, 'ytd-browse[page-subtype="home"]')).toBe(false);
  await setMode(h, MONEY);
  await page.waitForFunction(() => document.documentElement.hasAttribute("data-algone-show"));
  await expect.poll(() => isHiddenEl(page, 'ytd-browse[page-subtype="home"]')).toBe(true);
});

test("strict modes refuse snoozes, breaks, escapes and changes that show more", async ({ h }) => {
  await setMode(h, MONEY);
  const refusal = { ok: false, error: "Money mode is on. Switch modes to change this." };
  expect(await cmd(h, { t: "snooze", site: "youtube" })).toEqual(refusal);
  expect(await cmd(h, { t: "patch", patch: { op: "startBreak", until: Date.now() + 3_600_000 } })).toEqual(refusal);
  expect(await cmd(h, { t: "patch", patch: { op: "setSiteEnabled", site: "youtube", enabled: false } })).toEqual(refusal);
  expect(await cmd(h, { t: "barrierEscape" })).toEqual(refusal);
  expect(await cmd(h, { t: "barrierPass" })).toEqual(refusal);
  // Hiding more is still fine.
  expect((await cmd(h, { t: "patch", patch: { op: "setElement", site: "youtube", element: "comments", hidden: true } })).ok).toBe(true);
  // Fun mode lets a snooze through to the usual barrier.
  await setMode(h, FUN);
  const r = await cmd(h, { t: "snooze", site: "youtube" });
  expect(r.ok).toBe(true);
  expect(r.needsBarrier).toBe(true);
});

test("settings and the popup show the mode and where it came from", async ({ h }) => {
  await setMode(h, MONEY);
  const options = await h.context.newPage();
  await options.goto(`chrome-extension://${h.id}/options.html`);
  await expect(options.locator("#pc-mode")).toHaveText("Mode: Money (from your PC)");
  const popup = await h.context.newPage();
  await popup.goto(`chrome-extension://${h.id}/popup.html`);
  await expect(popup.locator("#pc-mode")).toHaveText("Mode: Money (from your PC)");
  await setMode(h, { mode: "draw", since: "", source: "profile" });
  await expect(options.locator("#pc-mode")).toHaveText("Mode: Draw (from this profile)");
});

test("extension pages and non-web pages are never blocked", async ({ h }) => {
  await setMode(h, DRAW);
  const page = await h.context.newPage();
  await page.goto(`chrome-extension://${h.id}/options.html`);
  await page.waitForTimeout(500);
  expect(page.url()).toBe(`chrome-extension://${h.id}/options.html`);
  await page.goto("about:blank");
  await page.waitForTimeout(300);
  expect(page.url()).toBe("about:blank");
});
