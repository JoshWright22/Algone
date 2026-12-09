// False-positive hunt for the stayOnPage guard (Twitch raids, Kick hosts): on the real sites,
// logged out, every way a user really moves between pages (a click on a card, the sidebar,
// search, keyboard, middle click, Back/Forward, the address bar, the logo, the site's own
// redirects) must go through, with no undo and no "Algone kept you on this page" notice.
// Every browser is muted and runs uBlock Origin (tests/live/browsers.mjs). Prints hosts and
// paths only.
//
//   node apps/extension/scripts/build.mjs --target chrome,firefox --test --out-dir apps/extension/dist-test
//   node tests/live/stay.mjs [--browser chromium|firefox] [--site twitch|kick]
//   (Firefox: FIREFOX_BIN = Firefox Developer Edition)
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { Button, By, Key } from "selenium-webdriver";
import { chromiumArgs, firefoxDriver, MUTED_ARGS } from "./browsers.mjs";

const { values: args } = parseArgs({
  options: {
    browser: { type: "string", default: "chromium" },
    site: { type: "string", default: "twitch,kick" },
    out: { type: "string", default: "local-snapshots/stay" },
  },
});

const EXT = resolve("apps/extension/dist-test/chrome");
if (!existsSync(EXT)) {
  console.error("Build first: node apps/extension/scripts/build.mjs --target chrome,firefox --test --out-dir apps/extension/dist-test");
  process.exit(2);
}

/** Past the guard's gesture window (5 s), so a late undo would show. */
const SETTLE_MS = 7_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** What the page says about the guard: is Algone on, was anything undone, is a notice up. */
const STATE_JS = `(() => {
  let undos = [];
  try { undos = JSON.parse(sessionStorage.getItem("algone-stay-undo") || "[]"); } catch {}
  return {
    path: location.pathname,
    algone: document.documentElement.hasAttribute("data-algone-show"),
    notice: document.querySelector("[data-algone-moved]")?.getAttribute("data-algone-moved") ?? null,
    undos: undos.length,
  };
})()`;

/** Marks the first visible match (in page order) so a real click can target it; returns its href. */
const PICK_JS = (selector, skip = "") => `(() => {
  document.querySelectorAll("[data-algone-probe]").forEach((e) => e.removeAttribute("data-algone-probe"));
  const skip = ${JSON.stringify(skip)};
  for (const e of document.querySelectorAll(${JSON.stringify(selector)})) {
    const r = e.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const href = e.getAttribute("href") || e.closest("a")?.getAttribute("href") || "";
    if (skip && new RegExp(skip).test(href)) continue;
    e.scrollIntoView({ block: "center" });
    e.setAttribute("data-algone-probe", "");
    return href || "(no href)";
  }
  return null;
})()`;

// ---- Browser adapters: the same steps drive Playwright (Chromium) and Selenium (Firefox). ----

async function chromiumBrowser() {
  const probe = await chromium.launch({ channel: "chromium", headless: true, args: MUTED_ARGS });
  const userAgent = (await (await probe.newPage()).evaluate(() => navigator.userAgent)).replace("HeadlessChrome", "Chrome");
  await probe.close();
  const dir = mkdtempSync(join(tmpdir(), "algone-stay-"));
  const ctx = await chromium.launchPersistentContext(dir, {
    channel: "chromium",
    headless: true,
    viewport: { width: 1366, height: 900 },
    userAgent,
    locale: "en-US",
    args: await chromiumArgs(EXT),
  });
  await sleep(5000);
  for (const p of ctx.pages()) if (p.url().startsWith("chrome-extension://")) await p.close().catch(() => {});
  let page = await ctx.newPage();
  const b = {
    name: "chromium",
    goto: (url) => page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 }),
    eval: (js) => page.evaluate(js),
    // A card whose link sits under other elements gets the click where a user's pointer lands.
    click: () => page.click("[data-algone-probe]", { timeout: 5_000 }).catch(async () => {
      const box = await page.locator("[data-algone-probe]").boundingBox();
      if (!box) throw new Error("not clickable");
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    }),
    enter: async () => {
      await page.focus("[data-algone-probe]");
      await page.keyboard.press("Enter");
    },
    tabTo: async (maxTabs = 400) => {
      // Real Tab presses until the marked element has focus, then Enter.
      for (let i = 0; i < maxTabs; i++) {
        await page.keyboard.press("Tab");
        if (await page.evaluate(() => document.activeElement?.hasAttribute("data-algone-probe"))) {
          await page.keyboard.press("Enter");
          return true;
        }
      }
      return false;
    },
    middle: async () => {
      const opened = ctx.waitForEvent("page", { timeout: 10_000 }).catch(() => null);
      await page.click("[data-algone-probe]", { button: "middle" });
      return opened;
    },
    type: async (selector, text, enter) => {
      await page.click(selector, { timeout: 10_000 });
      await page.keyboard.type(text, { delay: 60 });
      if (enter) await page.keyboard.press("Enter");
    },
    back: () => page.goBack({ timeout: 20_000 }).catch(() => {}),
    forward: () => page.goForward({ timeout: 20_000 }).catch(() => {}),
    /** Runs a check in another tab (a middle-clicked one). */
    inTab: async (tab, js) => {
      await tab.waitForLoadState("domcontentloaded").catch(() => {});
      await sleep(SETTLE_MS);
      const r = await tab.evaluate(js);
      await tab.close();
      return r;
    },
    close: async () => {
      await ctx.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return b;
}

async function firefoxBrowser() {
  const driver = await firefoxDriver();
  await driver.manage().setTimeouts({ pageLoad: 45_000, script: 30_000 });
  const marked = () => driver.findElement(By.css("[data-algone-probe]"));
  const b = {
    name: "firefox",
    goto: (url) => driver.get(url).catch((e) => console.log(`  (load: ${String(e).split("\n")[0].slice(0, 80)})`)),
    eval: (js) => driver.executeScript(`return ${js}`),
    click: async () => {
      const el = await marked();
      await el.click().catch(() => driver.actions().move({ origin: el }).click().perform());
    },
    enter: async () => {
      const el = await marked();
      await driver.executeScript("arguments[0].focus()", el);
      await driver.actions().sendKeys(Key.ENTER).perform();
    },
    tabTo: async (maxTabs = 400) => {
      for (let i = 0; i < maxTabs; i++) {
        await driver.actions().sendKeys(Key.TAB).perform();
        if (await driver.executeScript("return !!document.activeElement?.hasAttribute('data-algone-probe')")) {
          await driver.actions().sendKeys(Key.ENTER).perform();
          return true;
        }
      }
      return false;
    },
    middle: async () => {
      const before = await driver.getAllWindowHandles();
      const el = await marked();
      await driver.actions().move({ origin: el }).press(Button.MIDDLE).release(Button.MIDDLE).perform();
      await sleep(1500);
      const handle = (await driver.getAllWindowHandles()).find((h) => !before.includes(h));
      return handle ?? null;
    },
    type: async (selector, text, enter) => {
      const el = await driver.findElement(By.css(selector));
      await el.click();
      for (const ch of text) {
        await driver.actions().sendKeys(ch).perform();
        await sleep(60);
      }
      if (enter) await driver.actions().sendKeys(Key.ENTER).perform();
    },
    back: () => driver.navigate().back(),
    forward: () => driver.navigate().forward(),
    inTab: async (handle, js) => {
      const main = await driver.getWindowHandle();
      await driver.switchTo().window(handle);
      await sleep(SETTLE_MS);
      const r = await driver.executeScript(`return ${js}`);
      await driver.close();
      await driver.switchTo().window(main);
      return r;
    },
    close: () => driver.quit(),
  };
  return b;
}

// ---- Steps ----

const results = [];
function record(site, step, outcome, detail) {
  results.push({ site, step, outcome, detail });
  console.log(`  ${outcome.padEnd(13)} ${step}${detail ? `  (${detail})` : ""}`);
}

async function state(b) {
  try {
    return await b.eval(STATE_JS);
  } catch {
    await sleep(2000);
    return b.eval(STATE_JS);
  }
}

/**
 * One user move: `act` performs it and returns what it aimed at (or null when there was nothing
 * to aim at). Passes when, after the gesture window, the page is where `expect` says, nothing
 * was undone and no notice is up.
 */
async function step(b, site, name, act, expect) {
  try {
    const before = await state(b);
    const aimed = await act();
    if (aimed === null) return record(site, name, "inconclusive", "nothing to click");
    await sleep(SETTLE_MS);
    let after = await state(b);
    // A full page load can still be under way: read again before calling Algone absent.
    if (!after.algone) {
      await sleep(4000);
      after = await state(b);
    }
    const problems = [];
    if (after.undos > before.undos) problems.push("undone");
    if (after.notice) problems.push(`notice ${after.notice}`);
    if (!after.algone) problems.push("Algone not running");
    const where = expect ? expect(after.path, before.path, aimed) : true;
    if (!where) problems.push(`ended on ${after.path}`);
    record(site, name, problems.length ? "FALSE POSITIVE" : "ok", `${before.path} -> ${after.path}${problems.length ? `; ${problems.join(", ")}` : ""}`);
  } catch (e) {
    record(site, name, "inconclusive", String(e).split("\n")[0].slice(0, 120));
  }
}

const norm = (p) => (p || "").toLowerCase().replace(/\/+$/, "") || "/";
const reached = (aimed) => (path) => aimed === "(no href)" || norm(path) === norm(new URL(aimed, "https://x").pathname);
const moved = (path, from) => norm(path) !== norm(from);

/** Waits up to 15 s for something to click (sites fill their lists late). */
async function pick(b, selector, skip = "") {
  for (let i = 0; i < 15; i++) {
    const href = await b.eval(PICK_JS(selector, skip)).catch(() => null);
    if (href) return href;
    await sleep(1000);
  }
  return null;
}

async function clickStep(b, site, name, selector, how = "click", skip = "") {
  await step(b, site, name, async () => {
    const href = await pick(b, selector, skip);
    if (!href) return null;
    await sleep(400);
    if (how === "enter") await b.enter();
    else if (how === "tab") {
      if (!(await b.tabTo())) return null;
    } else await b.click();
    return href;
  }, (path, from, aimed) => reached(aimed)(path) || (aimed === "(no href)" && moved(path, from)));
}

async function middleStep(b, site, name, selector) {
  try {
    const href = await pick(b, selector);
    if (!href) return record(site, name, "inconclusive", "nothing to click");
    const before = await state(b);
    const tab = await b.middle();
    await sleep(2000);
    const after = await state(b);
    const problems = [];
    if (norm(after.path) !== norm(before.path)) problems.push(`this tab moved to ${after.path}`);
    if (after.notice) problems.push("notice here");
    if (!tab) problems.push("no new tab");
    else {
      const t = await b.inTab(tab, STATE_JS);
      if (t.notice || t.undos) problems.push(`new tab: notice ${t.notice} undos ${t.undos}`);
      if (!reached(href)(t.path)) problems.push(`new tab on ${t.path}`);
    }
    record(site, name, problems.length ? "FALSE POSITIVE" : "ok", `${href}${problems.length ? `; ${problems.join(", ")}` : ""}`);
  } catch (e) {
    record(site, name, "inconclusive", String(e).split("\n")[0].slice(0, 120));
  }
}

async function loadStep(b, site, name, url, expect) {
  await step(b, site, name, async () => {
    await b.goto(url);
    return url;
  }, expect);
}

const CHANNEL_SKIP = "^/(directory|videos|search|settings|downloads|turbo|jobs|p/|subs|prime|$)";

async function twitch(b) {
  const s = "twitch";
  const O = "https://www.twitch.tv";
  const VOD = 'a[href^="/videos/"]:not([data-a-target="video-player"] a)';
  console.log(`twitch (${b.name})`);
  // Browse, the home feed and sidebar recommendations are hidden by design, so a logged-out
  // user moves through search, channel pages, VODs and clips.
  await loadStep(b, s, "address bar: a channel's videos", `${O}/twitch/videos?filter=archives&sort=time`, (p) => p.startsWith("/twitch"));
  await clickStep(b, s, "click a VOD", VOD);
  await clickStep(b, s, "click the VOD's channel name", 'a[data-a-target="stream-info-card-component--channel-link"], a[href="/twitch"], h1 ~ a, a[class*="channel-link"]', "click", "^/(videos|directory|search|$)");
  await step(b, s, "Back (to the VOD)", async () => { await b.back(); return "back"; }, (p) => p.startsWith("/videos/"));
  await step(b, s, "Back (to the channel videos)", async () => { await b.back(); return "back"; }, (p) => p.startsWith("/twitch"));
  await step(b, s, "Forward (to the VOD)", async () => { await b.forward(); return "fwd"; }, (p) => p.startsWith("/videos/"));
  await step(b, s, "Forward (to the channel)", async () => { await b.forward(); return "fwd"; }, (p) => p.startsWith("/twitch"));
  await loadStep(b, s, "address bar: a channel's videos", `${O}/twitch/videos?filter=archives&sort=time`, (p) => p.startsWith("/twitch"));
  await clickStep(b, s, "keyboard: Enter on a focused VOD link", VOD, "enter");
  await loadStep(b, s, "address bar: a channel's videos", `${O}/twitch/videos?filter=archives&sort=time`, (p) => p.startsWith("/twitch"));
  await clickStep(b, s, "keyboard: Tab to a VOD link, Enter", VOD, "tab");
  await loadStep(b, s, "address bar: a channel's videos", `${O}/twitch/videos?filter=archives&sort=time`, (p) => p.startsWith("/twitch"));
  await middleStep(b, s, "middle click a VOD (new tab)", VOD);
  await loadStep(b, s, "address bar: a channel's clips", `${O}/twitch/clips?filter=clips&range=all`, (p) => p.startsWith("/twitch"));
  await clickStep(b, s, "click a clip from the channel's clips", 'a[href*="/clip/"]');
  await clickStep(b, s, "click the logo", 'a[data-a-target="home-link"], a[aria-label="Twitch Home"]');
  // Search.
  await loadStep(b, s, "address bar: /search?term=", `${O}/search?term=speedrun`, (p) => p.startsWith("/search"));
  await clickStep(b, s, "click a channel search result", 'a[href^="/"]', "click", "^/(search|directory|settings|downloads|turbo|jobs|p/|subs|prime|$)");
  await step(b, s, "Back (to search)", async () => { await b.back(); return "back"; }, (p) => p.startsWith("/search"));
  await clickStep(b, s, "click a category search result", 'a[href^="/directory/category/"]');
  await loadStep(b, s, "address bar: a channel", `${O}/twitch`, (p) => p.startsWith("/twitch"));
  await step(b, s, "search box: type a name, Enter", async () => {
    await b.type('input[type="search"], input[data-a-target="tw-input"][aria-label*="Search"]', "minecraft", true);
    return "search";
  }, (p) => p.startsWith("/search") || p.startsWith("/directory"));
  await loadStep(b, s, "address bar: a channel", `${O}/twitch`, (p) => p.startsWith("/twitch"));
  await step(b, s, "search box: type, click a suggestion", async () => {
    await b.type('input[type="search"], input[data-a-target="tw-input"][aria-label*="Search"]', "fortnite", false);
    await sleep(2500);
    const href = await pick(b, '[data-a-target="search-suggestions"] a, [role="listbox"] a, [role="dialog"] a[href], [data-a-target^="tray-search"] a, [id*="search"] a[href]');
    if (!href) return null;
    await b.click();
    return href;
  }, (p, from) => moved(p, from));
  // Addresses the site may rewrite on load.
  await loadStep(b, s, "address bar: /directory/following (logged out)", `${O}/directory/following`, () => true);
  await loadStep(b, s, "address bar: /videos/<id>", `${O}/videos/1`, () => true);
  await loadStep(b, s, "address bar: /<Channel> (capital letters)", `${O}/Twitch`, (p) => p.toLowerCase().startsWith("/twitch"));
  await loadStep(b, s, "address bar: the home page", `${O}/`, () => true);
}

async function kick(b) {
  const s = "kick";
  const O = "https://kick.com";
  const SKIP = "^/(category|categories|browse|search|following|clips|videos|terms|privacy|community|dmca|$)";
  console.log(`kick (${b.name})`);
  await loadStep(b, s, "address bar: /search?query=", `${O}/search?query=xqc`, () => true);
  await clickStep(b, s, "click a channel search result", 'main a[href^="/"]', "click", SKIP);
  await clickStep(b, s, "click the channel's Videos tab", 'a[href$="/videos"]');
  await clickStep(b, s, "click a past broadcast", 'a[href*="/videos/"]:not([href$="/videos"])');
  await step(b, s, "Back", async () => { await b.back(); return "back"; }, (p, from) => moved(p, from));
  await step(b, s, "Forward", async () => { await b.forward(); return "fwd"; }, (p, from) => moved(p, from));
  await loadStep(b, s, "address bar: a channel's clips", `${O}/xqc/clips`, () => true);
  await clickStep(b, s, "click a clip", 'a[href*="clip"]:not([href$="/clips"])');
  await loadStep(b, s, "address bar: a channel", `${O}/xqc`, () => true);
  await clickStep(b, s, "keyboard: Enter on a focused link", 'a[href$="/videos"], a[href$="/clips"], a[href$="/about"]', "enter");
  await clickStep(b, s, "click the logo", 'a[href="/"]');
  await loadStep(b, s, "address bar: a channel", `${O}/xqc`, () => true);
  await middleStep(b, s, "middle click a tab (new tab)", 'a[href$="/videos"], a[href$="/clips"], a[href$="/about"]');
  await loadStep(b, s, "address bar: /following (logged out)", `${O}/following`, () => true);
  await step(b, s, "search box: type a name, Enter", async () => {
    await b.type('input[type="search"], input[placeholder*="Search"], input[placeholder*="search"]', "trainwreckstv", true);
    return "search";
  }, () => true);
  await clickStep(b, s, "search: click a result", 'a[href^="/"]', "click", SKIP);
}

const SITES = { twitch, kick };
const b = args.browser === "firefox" ? await firefoxBrowser() : await chromiumBrowser();
try {
  for (const id of args.site.split(",")) await SITES[id](b);
} finally {
  await b.close().catch(() => {});
}
mkdirSync(args.out, { recursive: true });
writeFileSync(join(args.out, `${args.browser}.json`), JSON.stringify(results, null, 2));
const bad = results.filter((r) => r.outcome === "FALSE POSITIVE");
console.log(`\n${results.length} steps: ${results.filter((r) => r.outcome === "ok").length} ok, ${bad.length} false positive, ${results.filter((r) => r.outcome === "inconclusive").length} inconclusive`);
process.exit(bad.length ? 1 : 0);
