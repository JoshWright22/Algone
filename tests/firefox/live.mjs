// Checks every site in real Firefox with the Firefox build loaded as a temporary add-on.
// For each page: the expected feed elements exist and are hidden, protected items (search,
// results, the player) stay visible, and the leak checks in tests/live/leaks.mjs find no
// route back to a feed. Headless; your own profile is never touched.
//
//   node tests/firefox/live.mjs [--site twitch | --sites a,b] [--wait 7000]
//   node tests/firefox/live.mjs --signed-in [--from <firefox profile>] [--sites youtube,reddit]
//   node tests/firefox/live.mjs --profile <firefox profile dir>   use this profile in place
//
// --signed-in copies the chosen sites' cookies and storage from --from (default: cookie_profile
// in %LOCALAPPDATA%\Algone\personal.json) into a temporary profile, and deletes it afterwards.
// --profile uses the given directory as the profile itself, so pass a copy, never your own.
// Set FIREFOX_BIN to the browser (Developer Edition for the personal build).
// Writes JSON to --out (default test-results/firefox-live[-signed-in].json). Exit 1 if broken.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Builder } from "selenium-webdriver";
import firefox from "selenium-webdriver/firefox.js";
import {
  groupsFor, inspectInPage, judgePage, planSite, scrollInPage, seekEndInPage, siteOutcome, SIGNED_IN_DEFAULT,
} from "../live/checks.mjs";
import { makeSignedInProfile } from "../live/profile.mjs";
import { loadSites } from "../live/sites.mjs";

const { values: args } = parseArgs({
  options: {
    site: { type: "string" },
    sites: { type: "string" },
    wait: { type: "string", default: "7000" },
    profile: { type: "string" },
    "signed-in": { type: "boolean", default: false },
    from: { type: "string" },
    out: { type: "string" },
    mobile: { type: "boolean", default: false },
  },
});
const wanted = (args.sites ?? args.site ?? "").split(",").filter(Boolean);
const signedIn = args["signed-in"] || !!args.profile;
const sites = loadSites().filter((s) => (wanted.length ? wanted.includes(s.id) : !args["signed-in"] || SIGNED_IN_DEFAULT.includes(s.id)));
const out = resolve(args.out ?? `test-results/firefox-live${signedIn ? "-signed-in" : ""}.json`);
const wait = Number(args.wait);

let temp;
let profileDir = args.profile;
if (args["signed-in"] && !profileDir) {
  temp = await makeSignedInProfile({ from: args.from, sites: sites.map((s) => s.id) });
  profileDir = temp.dir;
}

const options = new firefox.Options().addArguments("-headless").windowSize({ width: 1366, height: 900 });
if (process.env.FIREFOX_BIN) options.setBinary(process.env.FIREFOX_BIN);
if (profileDir) options.addArguments("-profile", profileDir);
// Muted playback is allowed, so the end-screen checks can play the last seconds of a video.
options.setPreference("media.autoplay.default", 1);
options.setPreference("media.autoplay.blocking_policy", 0);
if (args.mobile) {
  options.setPreference("general.useragent.override", "Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0");
  options.windowSize({ width: 412, height: 900 });
}

const viewport = args.mobile ? "mobile" : "desktop";
const run = (fn, arg) => driver.executeAsyncScript(
  `const done = arguments[arguments.length - 1]; Promise.resolve((${fn})(arguments[0])).then(done, (e) => done(null));`,
  arg,
);

const driver = await new Builder().forBrowser("firefox").setFirefoxOptions(options).build();
const results = {};
let failed = false;
try {
  await driver.manage().setTimeouts({ script: 60_000, pageLoad: 45_000 });
  const main = await driver.getWindowHandle();
  await driver.installAddon(resolve("apps/extension/dist-test/firefox"), true);
  await driver.sleep(2500);
  // The welcome tab opens on install. Left open, it pushes the test tab into the background,
  // where Firefox throttles timers and pages render a few items a second.
  for (const handle of await driver.getAllWindowHandles()) {
    if (handle === main) continue;
    await driver.switchTo().window(handle);
    await driver.close();
  }
  await driver.switchTo().window(main);

  for (const site of sites) {
    const list = [];
    for (const page of planSite(site, { signedIn, viewport })) {
      const where = `${page.host}${page.path}`;
      let r;
      try {
        await driver.get(`https://${where}`);
        await driver.sleep(wait);
        if (page.scroll) await run(scrollInPage);
        if (page.action === "seekEnd" && !(await run(seekEndInPage))) {
          r = { outcome: "inconclusive", reasons: ["no video played"] };
        } else {
          const ran = await driver.executeScript(`return document.documentElement.hasAttribute("data-algone-show")`);
          const groups = groupsFor(site, page, { signedIn });
          const seen = await driver.executeScript(`return (${inspectInPage})(arguments[0])`, groups);
          r = !ran && !seen.wall?.found
            ? { outcome: "broken", reasons: ["Algone did not run"] }
            : judgePage(site, page, seen, undefined, { signedIn });
        }
      } catch (e) {
        r = { outcome: "inconclusive", reasons: [String(e).split("\n")[0].slice(0, 120)] };
      }
      list.push({ host: page.host, path: page.path, viewport, ...r });
      console.log(`${r.outcome.padEnd(13)} ${site.id} ${viewport} ${where} ${r.reasons.join("; ")}`);
    }
    results[site.id] = { outcome: siteOutcome(list), method: site.verified.method, pages: list };
  }
} finally {
  await driver.quit();
  temp?.cleanup();
}

const summary = { date: new Date().toISOString(), browser: "firefox", signedIn, viewport, sites: results };
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(summary, null, 2));
const broken = Object.entries(results).filter(([, v]) => v.outcome === "broken").map(([k]) => k);
failed = broken.length > 0;
console.log(`broken: ${broken.join(", ") || "none"}`);
process.exit(failed ? 1 : 0);
