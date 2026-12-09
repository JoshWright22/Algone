// Runs the checks the nightly relies on and stores last-good baselines.
// tests/live/run.mjs and tests/firefox/live.mjs are called as black boxes; the signed-in check
// is this file's own, in Firefox on a throwaway copy of a signed-in profile.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromiumSession } from "./browser.mjs";
import { liveChecksAreSafe } from "./adblock.mjs";
import { parseChromiumResults, parseFirefoxOutput } from "./util.mjs";

/** Kills a child and everything it started (browsers included), and nothing else. */
export function killTree(pid) {
  if (!pid) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
  else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
  }
}

/** Runs a command with a time limit. Resolves { code, out, timedOut }; output is also echoed. */
export function sh(cmd, args, { cwd = process.cwd(), env = {}, timeoutMin = 30, input = null, quiet = false } = {}) {
  return new Promise((done) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...env },
      shell: process.platform === "win32" && /^(npm|npx|claude|py)$/.test(cmd),
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    let out = "";
    const take = (d) => {
      const s = d.toString();
      out += s;
      if (out.length > 4_000_000) out = out.slice(-2_000_000);
      if (!quiet) process.stdout.write(s);
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    if (input !== null) {
      child.stdin.write(input);
      child.stdin.end();
    }
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMin * 60_000);
    child.on("error", (e) => {
      clearTimeout(timer);
      done({ code: 127, out: `${out}\n${e}`, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code: code ?? 1, out, timedOut });
    });
  });
}

const buildOnce = () => sh(process.execPath, ["apps/extension/scripts/build.mjs", "--target", "chrome,firefox", "--test", "--out-dir", "apps/extension/dist-test"], { timeoutMin: 30 });

/**
 * The test builds. A build takes seconds, but firefighter can pause a spot job for a long time
 * and the timer keeps running (12/09 3:30 AM: killed while paused), so it gets 30 minutes and
 * one more try. On failure, `why` says whether it timed out or what the build printed last.
 */
export async function buildTest() {
  let r = await buildOnce();
  if (r.code) r = await buildOnce();
  if (!r.code) return r;
  const tail = r.out.trim().split("\n").slice(-3).join(" | ").slice(0, 200);
  return { ...r, why: r.timedOut ? "timed out (paused or hung)" : `exit ${r.code}: ${tail}` };
}

/** Chromium live check (tests/live/run.mjs), logged out. */
export async function chromiumLive(sites, { only = null, out = "test-results/nightly/live" } = {}) {
  const safe = liveChecksAreSafe();
  if (!safe.ok) return { results: null, error: `chromium live check refused: ${safe.why}` };
  rmSync(out, { recursive: true, force: true });
  const args = ["tests/live/run.mjs", "--out", out];
  if (only) args.push("--site", only);
  const r = await sh(process.execPath, args, { timeoutMin: 40 });
  const file = join(out, "results.json");
  if (!existsSync(file)) return { results: null, error: r.timedOut ? "chromium live check timed out" : `chromium live check failed (${r.code})` };
  return { results: parseChromiumResults(JSON.parse(readFileSync(file, "utf8")), sites), out };
}

/** Firefox live check (tests/firefox/live.mjs), logged out. */
export async function firefoxLive(sites, { only = null, firefox = null } = {}) {
  const safe = liveChecksAreSafe();
  if (!safe.ok) return { results: null, error: `firefox live check refused: ${safe.why}` };
  const out = "test-results/nightly/firefox-live.json";
  rmSync(out, { force: true });
  const args = ["tests/firefox/live.mjs", "--out", out];
  if (only) args.push("--site", only);
  const r = await sh(process.execPath, args, { timeoutMin: 40, env: firefox ? { FIREFOX_BIN: firefox } : {} });
  // Prefer the JSON file; otherwise read its lines.
  for (const f of [out]) {
    if (!existsSync(f)) continue;
    try {
      const j = JSON.parse(readFileSync(f, "utf8"));
      if (j?.sites) return { results: parseChromiumResults(j, sites) };
    } catch {}
  }
  const results = parseFirefoxOutput(r.out, sites);
  if (!Object.keys(results).length) return { results: null, error: r.timedOut ? "firefox live check timed out" : `firefox live check gave no results (${r.code})` };
  return { results };
}

const slug = (path) => path.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 60) || "root";
export const baselineDir = (siteId) => resolve("local-snapshots", "nightly", siteId);
export const baselineFile = (siteId, mode, viewport, path) => join(baselineDir(siteId), `${mode}-${viewport}-${slug(path)}.json`);

/** The last-good descriptors for one element, preferring the same mode, then the other. */
export function loadLastGood(siteId, elementId, viewport, path, mode) {
  for (const m of [mode, mode === "signed-in" ? "logged-out" : "signed-in"]) {
    const f = baselineFile(siteId, m, viewport, path);
    if (!existsSync(f)) continue;
    try {
      const d = JSON.parse(readFileSync(f, "utf8")).elements?.[elementId];
      if (d?.length) return d;
    } catch {}
  }
  // Any page of the site that had this element.
  if (!existsSync(baselineDir(siteId))) return null;
  for (const f of readdirSync(baselineDir(siteId))) {
    try {
      const d = JSON.parse(readFileSync(join(baselineDir(siteId), f), "utf8")).elements?.[elementId];
      if (d?.length) return d;
    } catch {}
  }
  return null;
}

/** Whether a signed-in baseline holds this element on this page. */
export function seenSignedIn(siteId, elementId, path) {
  const f = baselineFile(siteId, "signed-in", "desktop", path);
  if (!existsSync(f)) return false;
  try {
    return !!JSON.parse(readFileSync(f, "utf8")).elements?.[elementId]?.length;
  } catch {
    return false;
  }
}

/** Stores what the element looked like on a page that passed. The session shows the page. */
export async function saveBaseline(session, site, probe, { mode, viewport }) {
  const loggedIn = mode === "signed-in";
  const elements = Object.fromEntries(probe.expect.map((id) => [id, site.elements.find((e) => e.id === id).selectors]));
  const described = await session.run("describeElements", { elements, allowAria: !loggedIn });
  if (Object.values(described).some((d) => !d.length)) return false;
  const snapshot = await session.snapshot(loggedIn).catch(() => null);
  mkdirSync(baselineDir(site.id), { recursive: true });
  writeFileSync(baselineFile(site.id, mode, viewport, probe.path), JSON.stringify({ date: new Date().toISOString(), site: site.id, path: probe.path, viewport, mode, elements: described, snapshot }));
  return true;
}

/** Saves a sanitized snapshot of a broken page for the agent. Returns its path. */
export async function saveBrokenSnapshot(session, site, path, { mode, viewport }) {
  const snapshot = await session.snapshot(mode === "signed-in").catch(() => null);
  if (!snapshot) return null;
  mkdirSync(baselineDir(site.id), { recursive: true });
  const f = join(baselineDir(site.id), `broken-${mode}-${viewport}-${slug(path)}.json`);
  writeFileSync(f, JSON.stringify(snapshot));
  return f;
}

/** Logged-out baselines for every probe page of the given sites, in plain Chromium. */
export async function captureLoggedOutBaselines(sites, passing) {
  let saved = 0;
  for (const viewport of ["desktop", "mobile"]) {
    const list = sites.flatMap((site) => site.probes.filter((p) => p.live && (p.viewport ?? "desktop") === viewport && passing(site.id, p.path, viewport)).map((p) => [site, p]));
    if (!list.length) continue;
    const session = await chromiumSession({ viewport });
    try {
      for (const [site, probe] of list) {
        const opened = await session.open(`https://${site.hosts[0]}${probe.path}`);
        if (opened.error || opened.status >= 400) continue;
        if (site.walls?.length && (await session.run("anyMatch", { selectors: site.walls }))) continue;
        if (await saveBaseline(session, site, probe, { mode: "logged-out", viewport }).catch(() => false)) saved++;
      }
    } finally {
      await session.close();
    }
  }
  return saved;
}

/**
 * The signed-in check, in Firefox on a copy of the signed-in profile, the way tests/live checks:
 * first without Algone (do the expected elements exist? baselines), then with the test build
 * installed (are they hidden, and does protected UI stay visible?). Checks every desktop probe,
 * logged-in ones too, and every protected page.
 * Returns { results, baselines } in the same shape as parseChromiumResults.
 */
export async function signedInCheck(session, sites, { addon }) {
  const plan = sites.map((site) => {
    const pages = new Map();
    for (const p of site.probes.filter((p) => (p.viewport ?? "desktop") === "desktop")) pages.set(p.path, { probe: p, protect: [] });
    for (const p of site.protected ?? []) {
      const e = pages.get(p.path) ?? { probe: null, protect: [] };
      e.protect.push(p);
      pages.set(p.path, e);
    }
    return { site, pages, failures: [], unseen: [], plain: new Map() };
  });
  // `settled(f)` says whether the page looks finished; if not, it gets two more looks, since
  // pages render later with the extension loaded.
  const facts = async (site, path, page, settled = () => true) => {
    const opened = await session.open(`https://${site.hosts[0]}${path}`);
    if (opened.error) return null;
    const expect = Object.fromEntries((page.probe?.expect ?? []).map((id) => [id, site.elements.find((e) => e.id === id).selectors]));
    let f = null;
    for (let i = 0; i < 3; i++) {
      if (i) await session.wait(4000);
      f = await session.run("pageFacts", { walls: site.walls ?? [], expect, protect: page.protect.map((p) => p.selector) }).catch(() => null);
      if (!f || f.wall || settled(f)) break;
    }
    return f && !f.wall ? f : null;
  };
  let baselines = 0;
  // Pass 1: no Algone.
  for (const s of plan) {
    for (const [path, page] of s.pages) {
      const f = await facts(s.site, path, page, (x) => !Object.values(x.expect).includes("missing"));
      if (!f) continue;
      s.plain.set(path, f);
      let missing = false;
      for (const [id, st] of Object.entries(f.expect)) {
        if (st !== "missing") continue;
        missing = true;
        // Missing counts only if a past run saw it signed in: otherwise the account may not be
        // signed in to this site, or the page differs for it, and that says nothing.
        if (seenSignedIn(s.site.id, id, path)) s.failures.push({ element: id, kind: "missing", path, viewport: "desktop", text: `${id}: no selector matches` });
        else s.unseen.push(`${id}@${path}`);
      }
      if (!missing && page.probe) baselines += Number(await saveBaseline(session, s.site, page.probe, { mode: "signed-in", viewport: "desktop" }).catch(() => false));
      if (missing) await saveBrokenSnapshot(session, s.site, path, { mode: "signed-in", viewport: "desktop" }).catch(() => {});
    }
  }
  // Pass 2: with the test build.
  if (session.driver && addon) {
    await session.driver.installAddon(addon, true);
    await session.driver.sleep(1500);
  }
  for (const s of plan) {
    for (const [path, page] of s.pages) {
      const before = s.plain.get(path);
      if (!before) continue;
      const ok = (x) => x.ran
        && Object.entries(x.expect).every(([id, st]) => before.expect[id] === "missing" || st !== "visible")
        && page.protect.every((p) => before.protect[p.selector] !== "visible" || x.protect[p.selector] === "visible");
      const f = await facts(s.site, path, page, ok);
      if (!f) continue;
      if (!f.ran) s.failures.push({ element: null, kind: "other", path, viewport: "desktop", text: `${path}: Algone did not run` });
      for (const [id, st] of Object.entries(f.expect)) {
        const el = s.site.elements.find((e) => e.id === id);
        if (before.expect[id] !== "missing" && st === "visible" && el.class === "algorithmic") s.failures.push({ element: id, kind: "visible", path, viewport: "desktop", text: `${id}: still visible with Algone on` });
      }
      for (const p of page.protect) {
        // A control the site itself keeps collapsed is not something Algone hid.
        if (before.protect[p.selector] === "visible" && f.protect[p.selector] !== "visible") s.failures.push({ element: null, kind: "protected", label: p.label, path, viewport: "desktop", text: `${p.label}: hidden by Algone` });
      }
    }
  }
  const results = {};
  for (const s of plan) {
    const outcome = s.failures.length ? "broken" : !s.plain.size || s.unseen.length ? "inconclusive" : "pass";
    results[s.site.id] = { outcome, failures: s.failures, unseen: s.unseen };
  }
  return { results, baselines };
}
