// Browser sessions for the nightly: a plain Chromium page (logged out) or Firefox on a temporary
// copy of a signed-in profile. Both expose the same small interface:
//   open(url), run(name, arg), snapshot(loggedIn), setContent(html), close()
import { chromium, devices } from "playwright";
import { KEEP_ATTRS, snapshotInPage } from "../../live/sanitize.mjs";
import { script } from "./inpage.mjs";

const WAIT_MS = Number(process.env.ALGONE_NIGHTLY_WAIT ?? 5000);

export async function chromiumSession({ viewport = "desktop", extension = null, headless = true } = {}) {
  const device = viewport === "mobile" ? devices["iPhone 15"] : { viewport: { width: 1366, height: 900 } };
  let browser;
  let context;
  if (extension) {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    context = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "algone-nightly-")), {
      channel: "chromium",
      headless,
      ...device,
      locale: "en-US",
      args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
    });
  } else {
    browser = await chromium.launch({ headless });
    context = await browser.newContext({ ...device, locale: "en-US" });
  }
  const page = await context.newPage();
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
      await browser?.close().catch(() => {});
    },
  };
}

/** Firefox via geckodriver. `profileDir` is used in place (it must be a throwaway copy). */
export async function firefoxSession({ profileDir = null, addon = null, binary = null, headless = true } = {}) {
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
  const driver = await new Builder().forBrowser("firefox").setFirefoxOptions(options).build();
  if (addon) {
    await driver.installAddon(addon, true);
    await driver.sleep(1500);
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
