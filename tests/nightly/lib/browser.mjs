// Browser sessions for the nightly: Chromium (logged out) or Firefox on a temporary copy of a
// signed-in profile. Always muted and with uBlock Origin (see adblock.mjs). Both expose:
//   open(url), run(name, arg), snapshot(loggedIn), setContent(html), close()
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, devices } from "playwright";
import { MUTED_ARGS, MUTED_PREFS, ublockChromiumDir, ublockXpi } from "./adblock.mjs";
import { KEEP_ATTRS, snapshotInPage } from "../../live/sanitize.mjs";
import { script } from "./inpage.mjs";

const WAIT_MS = Number(process.env.ALGONE_NIGHTLY_WAIT ?? 5000);

/**
 * Chromium, muted, with uBlock Origin Lite (and Algone when `extension` is given). `offline`
 * blocks every network request instead, for saved fixture pages: nothing can load, so nothing
 * can play, and no ad blocker is needed.
 */
export async function chromiumSession({ viewport = "desktop", extension = null, headless = true, offline = false } = {}) {
  const device = viewport === "mobile" ? devices["iPhone 15"] : { viewport: { width: 1366, height: 900 } };
  const exts = offline ? [] : [await ublockChromiumDir(), ...(extension ? [extension] : [])];
  if (!offline && !exts.length) throw new Error("refusing to start Chromium without uBlock Origin");
  const userDir = mkdtempSync(join(tmpdir(), "algone-nightly-"));
  const context = await chromium.launchPersistentContext(userDir, {
    channel: "chromium",
    headless,
    ...device,
    locale: "en-US",
    args: [...MUTED_ARGS, ...(exts.length ? [`--disable-extensions-except=${exts.join(",")}`, `--load-extension=${exts.join(",")}`] : [])],
  });
  if (offline) await context.route("**/*", (route) => (route.request().url().startsWith("data:") ? route.continue() : route.abort()));
  else await new Promise((r) => setTimeout(r, 2000)); // let the ad blocker load its lists
  const page = await context.newPage();
  for (const p of context.pages()) if (p !== page) await p.close().catch(() => {});
  const run = async (name, arg) => {
    const src = `(() => { ${script(name, JSON.stringify(arg))} })()`;
    try {
      return await page.evaluate(src);
    } catch (e) {
      if (!/context was destroyed|navigat/i.test(String(e))) throw e;
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      await page.waitForTimeout(2000);
      return page.evaluate(src);
    }
  };
  return {
    kind: "chromium",
    async open(url) {
      try {
        const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
        await page.waitForTimeout(WAIT_MS);
        return { status: res?.status() ?? 0 };
      } catch (e) {
        return { status: 0, error: String(e).split("\n")[0].slice(0, 120) };
      }
    },
    async setContent(html) {
      await page.setContent(html, { waitUntil: "domcontentloaded" });
    },
    run,
    wait: (ms) => page.waitForTimeout(ms),
    snapshot: (loggedIn) => page.evaluate(snapshotInPage, { keep: KEEP_ATTRS, loggedIn }),
    async close() {
      await context.close().catch(() => {});
      rmSync(userDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    },
  };
}

/**
 * Firefox via geckodriver, muted, with uBlock Origin (refused without it). `profileDir` is used
 * in place, so it must be a throwaway copy.
 */
export async function firefoxSession({ profileDir = null, addon = null, binary = null, headless = true } = {}) {
  const ubo = ublockXpi();
  const { Builder } = await import("selenium-webdriver");
  const firefox = (await import("selenium-webdriver/firefox.js")).default;
  const options = new firefox.Options().windowSize({ width: 1366, height: 900 });
  if (headless) options.addArguments("-headless");
  if (profileDir) options.addArguments("-profile", profileDir);
  if (binary) options.setBinary(binary);
  options.setPreference("browser.shell.checkDefaultBrowser", false);
  options.setPreference("browser.startup.homepage_override.mstone", "ignore");
  options.setPreference("datareporting.policy.dataSubmissionEnabled", false);
  options.setPreference("app.update.auto", false);
  options.setPreference("app.update.enabled", false);
  for (const [k, v] of Object.entries(MUTED_PREFS)) options.setPreference(k, v);
  const driver = await new Builder().forBrowser("firefox").setFirefoxOptions(options).build();
  try {
    const main = await driver.getWindowHandle();
    await driver.installAddon(ubo, true);
    if (addon) await driver.installAddon(addon, true);
    // uBlock Origin compiles its filter lists on first start.
    await driver.sleep(5000);
    for (const handle of await driver.getAllWindowHandles()) {
      if (handle === main) continue;
      await driver.switchTo().window(handle);
      await driver.close();
    }
    await driver.switchTo().window(main);
  } catch (e) {
    await driver.quit().catch(() => {});
    throw e;
  }
  const run = (name, arg) => driver.executeScript(script(name, "arguments[0]"), arg);
  return {
    kind: "firefox",
    driver,
    async open(url) {
      try {
        await driver.get(url);
        await driver.sleep(WAIT_MS);
        return { status: 200 };
      } catch (e) {
        return { status: 0, error: String(e).split("\n")[0].slice(0, 120) };
      }
    },
    async setContent(html) {
      await driver.get(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    },
    run,
    wait: (ms) => driver.sleep(ms),
    snapshot: (loggedIn) => driver.executeScript(`return (${snapshotInPage.toString()})(arguments[0]);`, { keep: KEEP_ATTRS, loggedIn }),
    async close() {
      await driver.quit().catch(() => {});
    },
  };
}
