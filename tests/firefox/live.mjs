// Checks every site in real Firefox with the Firefox build loaded as a temporary add-on.
// For each page: the expected feed elements exist and are hidden, protected items (search,
// results, the player) stay visible, and the leak checks in tests/live/leaks.mjs find no
// route back to a feed. Headless, muted, with uBlock Origin; your own profile is never touched.
//
//   node tests/firefox/live.mjs [--site twitch | --sites a,b] [--wait 7000]
//   node tests/firefox/live.mjs --signed-in [--from <firefox profile>] [--sites youtube,reddit]
//   node tests/firefox/live.mjs --profile <firefox profile dir>   use this profile in place
//   node tests/firefox/live.mjs --plain ...   without Algone: how many items each leak detector sees
//
// --signed-in copies the chosen sites' cookies and storage from --from (default: cookie_profile
// in %LOCALAPPDATA%\Algone\personal.json) into a temporary profile, and deletes it afterwards.
// --profile uses the given directory as the profile itself, so pass a copy, never your own.
// Set FIREFOX_BIN to the browser (Developer Edition for the personal build).
// Writes JSON to --out (default test-results/firefox-live[-signed-in].json). Exit 1 if broken.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { By } from "selenium-webdriver";
import { firefoxDriver } from "../live/browsers.mjs";
import {
  ACTIONS, actionsOf, FRAME_PLAY_BUTTONS, groupsFor, inspectInPage, judgePage, muteInPage, planSite, PLAY_BUTTONS, scrollInPage,
  siteOutcome, SIGNED_IN_DEFAULT, startFrameHost,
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
    "accept-signout": { type: "boolean", default: false },
    from: { type: "string" },
    out: { type: "string" },
    mobile: { type: "boolean", default: false },
    plain: { type: "boolean", default: false },
  },
});
// Copied session cookies used from a new browser can make a site end the real session
// (on 2026-12-08 a signed-in run was followed by a sign-out). So a signed-in run must be
// asked for twice.
if (args["signed-in"] && !args["accept-signout"]) {
  console.error("--signed-in can sign you out of the real browser. Add --accept-signout to run it anyway.");
  process.exit(2);
}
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

const viewport = args.mobile ? "mobile" : "desktop";
const run = (fn, arg) => driver.executeAsyncScript(
  `const done = arguments[arguments.length - 1]; Promise.resolve((${fn})(arguments[0])).then(done, (e) => done(null));`,
  arg,
);

const driver = await firefoxDriver({ profile: profileDir, mobile: args.mobile, plain: args.plain });
// Embedded players are checked inside an iframe on a neutral local page.
const frameHost = await startFrameHost();
const results = {};
let failed = false;
try {
  await driver.manage().setTimeouts({ script: 120_000, pageLoad: 45_000 });
  for (const site of sites) {
    const list = [];
    for (const page of planSite(site, { signedIn, viewport })) {
      const where = `${page.host}${page.path}`;
      let r;
      try {
        await driver.get(page.frame ? frameHost.url(`https://${where}`) : `https://${where}`);
        await driver.sleep(wait);
        if (page.frame) {
          const frame = (await driver.findElements(By.css("iframe#algone-framed")))[0];
          if (!frame) throw new Error("the embedded frame did not load");
          await driver.switchTo().frame(frame);
        }
        if (page.scroll) await run(scrollInPage);
        if (page.action) {
          // Muted first, then a real click: autoplay is blocked, and a click is a user gesture.
          await run(muteInPage);
          for (const button of await driver.findElements(By.css(page.frame ? FRAME_PLAY_BUTTONS : PLAY_BUTTONS))) {
            if (!(await button.isDisplayed().catch(() => false))) continue;
            await button.click().catch(() => {});
            break;
          }
          await run(muteInPage);
        }
        let after;
        for (const a of actionsOf(page)) {
          after = await run(ACTIONS[a]);
          if (!after) break;
        }
        if (page.action && !after) {
          r = { outcome: "inconclusive", reasons: ["no video played"] };
        } else {
          const ranCheck = () => driver.executeScript(`return document.documentElement.hasAttribute("data-algone-show")`);
          // A page that reloaded itself (consent, a redirect) gets a few more seconds.
          const ran = (await ranCheck()) || (await driver.sleep(4000), await ranCheck());
          const groups = groupsFor(site, page, { signedIn });
          const seen = await driver.executeScript(`return (${inspectInPage})(arguments[0])`, groups);
          r = args.plain
            ? {
              // Without Algone: shows which leak detectors still see something, so a detector
              // that never fires can be spotted and rewritten.
              outcome: "plain",
              reasons: page.detectors.map((d, i) => `${d.label}: ${seen[`leak:${i}`].shown}`),
            }
            : !ran && !seen.wall?.found
            ? { outcome: "broken", reasons: ["Algone did not run"] }
            : judgePage(site, page, seen, undefined, { signedIn, after });
        }
      } catch (e) {
        r = { outcome: "inconclusive", reasons: [String(e).split("\n")[0].slice(0, 120)] };
      } finally {
        if (page.frame) await driver.switchTo().defaultContent().catch(() => {});
      }
      list.push({ host: page.host, path: page.path, viewport, ...(page.frame ? { framed: true } : {}), ...r });
      console.log(`${r.outcome.padEnd(13)} ${site.id} ${viewport} ${where}${page.frame ? " (framed)" : ""} ${r.reasons.join("; ")}`);
    }
    results[site.id] = { outcome: siteOutcome(list), method: site.verified.method, pages: list };
  }
} finally {
  await driver.quit();
  temp?.cleanup();
  await frameHost.close();
}

const summary = { date: new Date().toISOString(), browser: "firefox", signedIn, viewport, sites: results };
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(summary, null, 2));
const broken = Object.entries(results).filter(([, v]) => v.outcome === "broken").map(([k]) => k);
failed = broken.length > 0;
console.log(`broken: ${broken.join(", ") || "none"}`);
process.exit(failed ? 1 : 0);
