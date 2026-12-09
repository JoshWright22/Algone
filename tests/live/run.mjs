// Checks rules against the real sites in Chromium. Results are pass, broken, or inconclusive.
// Every browser is muted and runs uBlock Origin (tests/live/browsers.mjs).
// Each page is opened twice: without Algone (do the feed selectors still match?) and with it
// (is the feed hidden, does protected UI stay, do the leak checks in leaks/ find a way back
// to a feed?).
//
//   npm run test:live                                   logged out
//   node tests/live/run.mjs --signed-in [--from <firefox profile>] [--sites youtube,reddit]
//       imports the chosen sites' cookies from a signed-in Firefox profile (default:
//       cookie_profile in %LOCALAPPDATA%\Algone\personal.json) into throwaway profiles
//   npm run check:logged-in -- --profile <dir>          a Chromium profile you signed in to
//
// Writes <out>/results.json (default test-results/live, or test-results/live-signed-in).
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, devices } from "playwright";
import {
  ACTIONS, actionsOf, FRAME_PLAY_BUTTONS, groupsFor, inspectInPage, judgePage, muteInPage, planSite, PLAY_BUTTONS, scrollInPage,
  siteOutcome, SIGNED_IN_DEFAULT, startFrameHost,
} from "./checks.mjs";
import { chromiumArgs, MUTED_ARGS } from "./browsers.mjs";
import { makeSignedInProfile } from "./profile.mjs";
import { KEEP_ATTRS, snapshotInPage } from "./sanitize.mjs";
import { loadSites } from "./sites.mjs";

const { values: args } = parseArgs({
  options: {
    "logged-in": { type: "boolean", default: false },
    "signed-in": { type: "boolean", default: false },
    "accept-signout": { type: "boolean", default: false },
    profile: { type: "string" },
    from: { type: "string" },
    out: { type: "string" },
    site: { type: "string" },
    sites: { type: "string" },
    viewport: { type: "string" },
    "simulate-break": { type: "string" },
  },
});

const EXT = resolve("apps/extension/dist-test/chrome");
if (!existsSync(EXT)) {
  console.error("Build first: node apps/extension/scripts/build.mjs --target chrome --test --out-dir apps/extension/dist-test");
  process.exit(2);
}
const viaProfile = args["logged-in"];
if (viaProfile && !args.profile) {
  console.error("--logged-in needs --profile <dir>, a browser profile you have signed in to.");
  process.exit(2);
}
const signedIn = viaProfile || args["signed-in"];
// Copied session cookies used from a new browser can make a site end the real session
// (on 2026-12-08 a signed-in run was followed by a sign-out). So a signed-in run must be
// asked for twice.
if (args["signed-in"] && !args["accept-signout"]) {
  console.error("--signed-in can sign you out of the real browser. Add --accept-signout to run it anyway.");
  process.exit(2);
}
const wanted = (args.sites ?? args.site ?? "").split(",").filter(Boolean);
const sites = loadSites().filter((s) => (wanted.length ? wanted.includes(s.id) : !args["signed-in"] || SIGNED_IN_DEFAULT.includes(s.id)));
const outDir = args.out ?? (signedIn ? "test-results/live-signed-in" : "test-results/live");
mkdirSync(outDir, { recursive: true });

let copied;
if (args["signed-in"]) copied = await makeSignedInProfile({ from: args.from, sites: sites.map((s) => s.id) });

// Some sites refuse a browser that calls itself HeadlessChrome, so send the plain name.
const probe = await chromium.launch({ channel: "chromium", headless: true, args: MUTED_ARGS });
const userAgent = (await (await probe.newPage()).evaluate(() => navigator.userAgent)).replace("HeadlessChrome", "Chrome");
await probe.close();

/** A site can redirect while it is being read, so a lost page gets one more try. */
async function settled(page, read) {
  try {
    return await read();
  } catch (e) {
    if (!/context was destroyed|navigat/i.test(String(e))) throw e;
    await page.waitForLoadState("domcontentloaded").catch(() => {});
    await page.waitForTimeout(2000);
    return read();
  }
}

// Embedded players are checked inside an iframe on a neutral local page.
const frameHost = await startFrameHost();

/** Where a page's checks run: the tab, or for a framed page the embedded frame (null if it never loaded). */
const scopeOf = (tab, page) => (page?.frame ? tab.frames().find((f) => f.url().startsWith(`https://${page.host}/`)) ?? null : tab);

async function open(context, url, page) {
  const tab = await context.newPage();
  try {
    const res = await tab.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await tab.waitForTimeout(5000);
    if (page?.frame && !scopeOf(tab, page)) return { page: tab, status: 0, error: "the embedded frame did not load" };
    if (page?.scroll) await settled(tab, () => scopeOf(tab, page).evaluate(scrollInPage));
    return { page: tab, status: res?.status() ?? 0 };
  } catch (e) {
    return { page: tab, status: 0, error: String(e).split("\n")[0].slice(0, 120) };
  }
}

const breakSelectors = (site, groups) => {
  if (args["simulate-break"] !== site.id) return groups;
  return Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, k.startsWith("el:") ? v.map((s) => `${s}-simulated-break`) : v]));
};

async function runPage(site, page, ctxPlain, ctxExt) {
  const target = `https://${page.host}${page.path}`;
  const url = page.frame ? frameHost.url(target) : target;
  const groups = groupsFor(site, page, { signedIn });
  const needPlain = page.expect.length > 0 || page.protect.length > 0 || page.keep.length > 0;
  let plainSeen;
  let snapshot;
  if (needPlain) {
    const plain = await open(ctxPlain, url, page);
    if (plain.error || plain.status >= 400 || plain.status === 0) {
      await plain.page.close();
      return { outcome: "inconclusive", reasons: [plain.error ?? `HTTP ${plain.status}`] };
    }
    plainSeen = await settled(plain.page, () => scopeOf(plain.page, page).evaluate(inspectInPage, breakSelectors(site, groups)));
    if (page.expect.some((id) => !plainSeen[`el:${id}`].found) && !plainSeen.wall?.found) {
      snapshot = await scopeOf(plain.page, page).evaluate(snapshotInPage, { keep: KEEP_ATTRS, loggedIn: signedIn }).catch(() => undefined);
    }
    await plain.page.close();
  }
  const ext = await open(ctxExt, url, page);
  try {
    if (ext.error || ext.status >= 400 || ext.status === 0) {
      return { outcome: "inconclusive", reasons: [ext.error ?? `HTTP ${ext.status}`] };
    }
    const scope = () => scopeOf(ext.page, page);
    if (!scope()) return { outcome: "inconclusive", reasons: ["the embedded frame did not load"] };
    if (page.action) {
      // Muted first, then a real click: autoplay is blocked, and a click is a user gesture.
      await scope().evaluate(muteInPage).catch(() => {});
      const buttons = page.frame ? `${FRAME_PLAY_BUTTONS} >> visible=true` : PLAY_BUTTONS;
      await scope().locator(buttons).first().click({ timeout: 5000 }).catch(() => {});
      await scope().evaluate(muteInPage).catch(() => {});
    }
    let after;
    for (const a of actionsOf(page)) {
      after = await settled(ext.page, () => scope().evaluate(ACTIONS[a]));
      if (!after) break;
    }
    if (page.action && !after) {
      return { outcome: "inconclusive", reasons: ["no video played"] };
    }
    const extSeen = await settled(ext.page, () => scope().evaluate(inspectInPage, groups));
    const r = judgePage(site, page, extSeen, plainSeen, { signedIn, after });
    if (r.outcome === "broken" && !snapshot && !signedIn) {
      snapshot = await scope().evaluate(snapshotInPage, { keep: KEEP_ATTRS, loggedIn: signedIn }).catch(() => undefined);
    }
    return { ...r, snapshot };
  } finally {
    await ext.page.close();
  }
}

const launch = async (profile, ext, device, cookies) => {
  const dir = profile ?? mkdtempSync(join(tmpdir(), "algone-live-"));
  const ctx = await chromium.launchPersistentContext(dir, {
    channel: "chromium",
    headless: !profile,
    ...(device ?? { viewport: { width: 1366, height: 900 } }),
    userAgent: device ? device.userAgent : userAgent,
    locale: "en-US",
    // Muted, with uBlock Origin in both contexts; Algone only in the second.
    args: await chromiumArgs(ext ? EXT : undefined),
  });
  if (cookies?.length) await ctx.addCookies(cookies).catch(async () => {
    // One malformed cookie fails the whole call, so fall back to one at a time.
    for (const c of cookies) await ctx.addCookies([c]).catch(() => {});
  });
  ctx.dir = profile ? undefined : dir;
  // uBlock Origin compiles its filter lists on first start. Then close the tabs the
  // extensions opened (Algone's welcome page), so every check starts from the same state.
  await new Promise((r) => setTimeout(r, 5000));
  for (const p of ctx.pages()) if (p.url().startsWith("chrome-extension://")) await p.close().catch(() => {});
  return ctx;
};

const results = {};
const viewports = args.viewport ? [args.viewport] : ["desktop", "mobile"];
try {
  for (const name of viewports) {
    const device = name === "mobile" ? devices["iPhone 15"] : null;
    const plain = await launch(args.profile, false, device, copied?.cookies);
    const ext = await launch(args.profile ? `${args.profile}-ext` : undefined, true, device, copied?.cookies);
    for (const site of sites) {
      for (const page of planSite(site, { signedIn, viewport: name })) {
        const r = await runPage(site, page, plain, ext).catch((e) => ({
          outcome: "inconclusive", reasons: [String(e).split("\n")[0].slice(0, 120)],
        }));
        if (r.snapshot) {
          writeFileSync(join(outDir, `${site.id}-${name}.json`), JSON.stringify(r.snapshot));
          delete r.snapshot;
        }
        const reason = r.reasons.join("; ");
        (results[site.id] ??= []).push({ host: page.host, path: page.path, viewport: name, ...(page.frame ? { framed: true } : {}), outcome: r.outcome, reason, reasons: r.reasons });
        console.log(`${r.outcome.padEnd(13)} ${site.id} ${name} ${page.host}${page.path}${page.frame ? " (framed)" : ""} ${reason}`);
      }
    }
    for (const ctx of [plain, ext]) {
      await ctx.close();
      if (ctx.dir) rmSync(ctx.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    }
  }
} finally {
  copied?.cleanup();
  await frameHost.close();
}

const summary = {
  date: new Date().toISOString(),
  browser: "chromium",
  loggedIn: signedIn,
  signedIn,
  sites: Object.fromEntries(sites.map((s) => {
    const list = results[s.id] ?? [];
    return [s.id, { outcome: siteOutcome(list), tier: s.tier, method: s.verified.method, probes: list }];
  })),
};
writeFileSync(join(outDir, "results.json"), JSON.stringify(summary, null, 2));
const broken = Object.entries(summary.sites).filter(([, v]) => v.outcome === "broken").map(([k]) => k);
console.log(`broken: ${broken.join(", ") || "none"}`);
