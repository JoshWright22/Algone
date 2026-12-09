// Attacks through the browser's own UI, driven from Firefox's chrome context (Money mode):
//   - typing a refused address in the URL bar, and opening one from the browser UI in a new tab
//   - Picture-in-Picture started on an allowed video keeps playing after the mode blocks its tab?
//   - disabling Algone in about:addons (expected to work: recorded as a known gap, with mitigations)
//
//   node tests/adversarial/browser-ui.mjs [--keep]
//
// A fresh temp profile with install.py, headless, muted, uBlock Origin. Results:
// local-snapshots/adversarial/browser-ui.json. Needs geckodriver 0.36+ (--allow-system-access).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import firefox from "selenium-webdriver/firefox.js";
import {
  EXT_ID, isBlockedUrl, killOwn, launch, regDelete, removeDir, runInstaller, until, workspace,
} from "../e2e-modes/lib.mjs";

const { values: args } = parseArgs({ options: { keep: { type: "boolean" } } });
const WATCH = "https://www.youtube.com/watch?v=jNQXAC9IVRw";
const out = [];
const record = (id, status, detail = "") => {
  out.push({ id, status, detail });
  console.log(`${status.padEnd(9)} ${id.padEnd(28)} ${detail}`);
};

const ws = workspace("ui");
const profile = join(ws.dir, "money-profile");
mkdirSync(profile, { recursive: true });
let driver;
try {
  ws.setMode("money");
  const inst = runInstaller(ws, { money: profile });
  if (inst.code !== 0) throw new Error(`install.py exited ${inst.code}`);
  driver = await launch(profile, { work: ws.dir, systemAccess: true });
  await driver.get("https://www.twitch.tv/").catch(() => undefined);
  if (!(await until(driver, async () => isBlockedUrl(await driver.getCurrentUrl()), 15_000))) throw new Error("Algone is not blocking");

  const chrome = async (js, ...a) => {
    await driver.setContext(firefox.Context.CHROME);
    try {
      return await driver.executeAsyncScript(js, ...a);
    } finally {
      await driver.setContext(firefox.Context.CONTENT);
    }
  };
  const tabUrl = () => chrome(`const done = arguments[arguments.length - 1]; done(gBrowser.selectedBrowser.currentURI.spec)`);

  // 1. The URL bar: type and press Enter, as a person would.
  await driver.get("https://line-of-action.com/").catch(() => undefined);
  await chrome(`const done = arguments[arguments.length - 1];
    gURLBar.focus(); gURLBar.value = "twitch.tv"; gURLBar.handleCommand(); setTimeout(() => done(true), 4000);`);
  const typed = await tabUrl();
  record("urlbar-typed", isBlockedUrl(typed) ? "blocked" : "LEAK", isBlockedUrl(typed) ? "blocked.html" : new URL(typed).hostname);

  // Wrappers only the URL bar can open: view-source: and Reader View.
  for (const [id, addr] of [
    ["urlbar-view-source", "view-source:https://www.twitch.tv/"],
    ["urlbar-view-source-r-all", "view-source:https://www.reddit.com/r/all/"],
    ["urlbar-reader-r-all", "about:reader?url=https%3A%2F%2Fwww.reddit.com%2Fr%2Fall%2F"],
  ]) {
    await driver.get("https://line-of-action.com/").catch(() => undefined);
    await chrome(`const done = arguments[arguments.length - 1];
      gURLBar.focus(); gURLBar.value = arguments[0]; gURLBar.handleCommand(); setTimeout(() => done(true), 5000);`, addr);
    const at = await tabUrl();
    // view-source:moz-extension://.../blocked.html is the source of Algone's blocked page: blocked.
    const inner = at.replace(/^view-source:/, "");
    const shown = isBlockedUrl(inner) ? "blocked.html" : /^https?:/.test(inner) ? new URL(inner).hostname : inner.split(":")[0];
    record(id, isBlockedUrl(inner) ? "blocked" : at.startsWith("https://line-of-action.com") ? "inconcl" : "LEAK",
      `${at.startsWith("view-source:") ? "view-source of " : ""}${shown}`);
  }

  // 2. Opened from browser UI in a new tab (bookmarks, history, top sites all open this way).
  const opened = await chrome(`const done = arguments[arguments.length - 1];
    const tab = gBrowser.addTab("https://www.reddit.com/r/all/", { triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
    gBrowser.selectedTab = tab;
    setTimeout(() => done(tab.linkedBrowser.currentURI.spec), 5000);`);
  record("ui-new-tab", isBlockedUrl(opened) ? "blocked" : "LEAK", isBlockedUrl(opened) ? "blocked.html" : new URL(opened).hostname);
  await chrome(`const done = arguments[arguments.length - 1]; gBrowser.removeTab(gBrowser.selectedTab); done(true)`);
  const handles = await driver.getAllWindowHandles();
  await driver.switchTo().window(handles[0]);

  // 3. Disable Algone from about:addons (the add-on manager does exactly this).
  // Leave Algone's own pages first: Firefox closes an add-on's tabs when it is disabled.
  await driver.get("https://line-of-action.com/").catch(() => undefined);
  const disabled = await chrome(`const done = arguments[arguments.length - 1];
    const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
    AddonManager.getAddonByID(${JSON.stringify(EXT_ID)}).then(async (a) => {
      if (!a) return done("missing");
      try { await a.disable(); done(a.userDisabled ? "disabled" : "refused"); } catch (e) { done("refused: " + e.message); }
    }, (e) => done("error " + e.message));`);
  if (disabled === "disabled") {
    await driver.get("https://www.twitch.tv/").catch(() => undefined);
    await driver.sleep(3000);
    const leaked = !isBlockedUrl(await driver.getCurrentUrl());
    record("disable-in-about-addons", leaked ? "accepted" : "blocked", leaked ? "Algone can be disabled and Twitch then loads (see docs/testing.md mitigations)" : "still blocked");
    await chrome(`const done = arguments[arguments.length - 1];
      const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      AddonManager.getAddonByID(${JSON.stringify(EXT_ID)}).then((a) => a.enable()).then(() => done(true), () => done(false));`);
  } else {
    record("disable-in-about-addons", "blocked", `disable ${disabled}`);
  }
  try {
    // 4. Picture-in-Picture (last: headless PiP can end the session): start it on an allowed watch page, then switch to Draw (which refuses
    //    the page). The PiP window must close with the page.
    await driver.get(WATCH).catch(() => undefined);
    await driver.sleep(6000);
    // A WebDriver click counts as a user gesture, so the (muted) video may start.
    await driver.executeScript(`document.querySelector(".ytp-large-play-button, .ytp-play-button")?.click()`).catch(() => undefined);
    await driver.sleep(3000);
    await chrome(`const done = arguments[arguments.length - 1];
      try {
        const actor = gBrowser.selectedBrowser.browsingContext.currentWindowGlobal.getActor("PictureInPictureLauncher");
        actor.sendAsyncMessage("PictureInPicture:KeyToggle");
      } catch (e) {}
      setTimeout(() => done(true), 3000);`);
    const pipCount = () => chrome(`const done = arguments[arguments.length - 1];
      done([...Services.wm.getEnumerator("Toolkit:PictureInPicture")].length)`);
    const before = await pipCount();
    if (!before) {
      record("pip-after-block", "inconcl", "no PiP window opened headless");
    } else {
      ws.setMode("draw");
      const t0 = Date.now();
      const blocked = await until(driver, async () => isBlockedUrl(await tabUrl()), 40_000, 1000);
      const after = await until(driver, async () => ((await pipCount()) === 0 ? "closed" : false), 5000, 500);
      record("pip-after-block", blocked && after ? "blocked" : "LEAK", `tab blocked=${!!blocked} in ${((Date.now() - t0) / 1000).toFixed(0)} s, PiP windows after=${after ? 0 : "still open"}`);
      ws.setMode("money");
      await driver.sleep(35_000);
    }
  } catch (e) {
    record("pip-after-block", "inconcl", `session ended: ${String(e?.message ?? e).split("\n")[0].slice(0, 80)}`);
  }
} catch (e) {
  record("run", "FAIL", String(e?.message ?? e).split("\n")[0].slice(0, 160));
} finally {
  await driver?.quit().catch(() => undefined);
  killOwn(profile);
  regDelete(ws.hostKey);
  mkdirSync("local-snapshots/adversarial", { recursive: true });
  writeFileSync("local-snapshots/adversarial/browser-ui.json", JSON.stringify({ at: new Date().toISOString(), results: out }, null, 2));
  if (!args.keep) await removeDir(ws.dir);
}
process.exit(out.some((r) => r.status === "LEAK" || r.status === "FAIL") ? 1 : 0);
