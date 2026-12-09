// The nightly self-repair job. Checks every site, repairs broken selectors with plain code, calls
// one agent only when that fails, re-tests, commits, pushes and reinstalls. See docs/nightly.md.
//   node tests/nightly/run.mjs [--dry-run] [--site <id>] [--no-push] [--no-agent]
// Exit code 0 when every site passes or was repaired, 1 otherwise.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
process.chdir(repoRoot);

const { loadSites } = await import("../live/sites.mjs");
const { chromiumSession, firefoxSession } = await import("./lib/browser.mjs");
const { buildTest, chromiumLive, firefoxLive, killTree, loadLastGood, saveBaseline, saveBrokenSnapshot, captureLoggedOutBaselines, sh, signedInCheck } = await import("./lib/checks.mjs");
const { nightlyConfig, readPersonal, localAppData } = await import("./lib/config.mjs");
const { copySignedInProfile } = await import("./lib/profile-copy.mjs");
const { findRepair, protectedPages } = await import("./lib/repair.mjs");
const { addSelector, changedFiles, markVerified, readRule, revertRule, ruleFile } = await import("./lib/rules-file.mjs");
const { agentPrompt, allowedFiles, paceGate, runAgent } = await import("./lib/agent.mjs");
const { CSV_HEADER, csvLine, leakHits, mergeOutcomes, scrub, weakened } = await import("./lib/util.mjs");

const { values: args } = parseArgs({
  options: {
    "dry-run": { type: "boolean", default: false },
    site: { type: "string" },
    "no-push": { type: "boolean", default: false },
    "no-agent": { type: "boolean", default: false },
    "no-firefox": { type: "boolean", default: false },
    "no-signed-in": { type: "boolean", default: false },
    // Test only, with --dry-run: break one element's selectors in the working copy first, to
    // prove the scripted repair end to end. Format <site>:<element>.
    break: { type: "string" },
  },
});
const dry = args["dry-run"];
const personal = readPersonal();
const cfg = nightlyConfig(personal);
const notes = [];
const note = (s) => {
  s = scrub(s);
  notes.push(s);
  console.log(`[nightly] ${s}`);
};
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();
const report = { sites: 0, passed: 0, broken: 0, repairedScript: [], repairedAgent: [], stillBroken: [], commit: "" };

function writeCsv() {
  try {
    mkdirSync(dirname(cfg.log), { recursive: true });
    if (!existsSync(cfg.log)) writeFileSync(cfg.log, `${CSV_HEADER}\n`);
    appendFileSync(cfg.log, `${csvLine({ ...report, notes: notes.join("; ") })}\n`);
  } catch (e) {
    console.error(`[nightly] could not write the log: ${String(e).slice(0, 120)}`);
  }
}

// One run at a time.
const lockFile = join(localAppData(), "Algone", "nightly.lock");
function takeLock() {
  mkdirSync(dirname(lockFile), { recursive: true });
  if (existsSync(lockFile)) {
    const pid = Number(readFileSync(lockFile, "utf8"));
    try {
      process.kill(pid, 0);
      return false;
    } catch {}
  }
  writeFileSync(lockFile, String(process.pid));
  return true;
}
const dropLock = () => {
  try {
    if (Number(readFileSync(lockFile, "utf8")) === process.pid) rmSync(lockFile);
  } catch {}
};

let cleanup = [];
async function finish(code) {
  for (const f of cleanup.reverse()) await Promise.resolve().then(f).catch(() => {});
  cleanup = [];
  writeCsv();
  dropLock();
  console.log(`[nightly] done: ${report.passed}/${report.sites} passed, repaired ${[...report.repairedScript, ...report.repairedAgent].join(", ") || "none"}, still broken ${report.stillBroken.join(", ") || "none"}`);
  process.exit(code);
}
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => finish(1));

if (!takeLock()) {
  note("another nightly run is active");
  report.sites = 0;
  writeCsv();
  process.exit(1);
}

// a. Up to date, clean, on main.
const branch = git("rev-parse", "--abbrev-ref", "HEAD");
const dirty = git("status", "--porcelain").length > 0;
if (!dry) {
  if (branch !== "main" || dirty) {
    note(branch !== "main" ? `aborted: on ${branch}, not main` : "aborted: working tree not clean");
    await finish(1);
  }
  const before = git("rev-parse", "HEAD");
  try {
    git("pull", "--ff-only");
  } catch {
    note("aborted: git pull --ff-only failed");
    await finish(1);
  }
  const after = git("rev-parse", "HEAD");
  const lockChanged = before !== after && git("diff", "--name-only", before, after).split("\n").includes("package-lock.json");
  // The scheduled task pulls before this script starts, so also compare the lock file with
  // what npm last installed.
  const installed = "node_modules/.package-lock.json";
  const stale = !existsSync(installed) || statSync("package-lock.json").mtimeMs > statSync(installed).mtimeMs;
  if (lockChanged || stale) {
    {
      const r = await sh("npm", ["ci", "--no-audit", "--no-fund"], { timeoutMin: 10 });
      if (r.code) {
        note("aborted: npm ci failed");
        await finish(1);
      }
    }
  }
} else {
  note(`dry-run on ${branch}${dirty ? " (uncommitted changes)" : ""}`);
}

const touched = new Set(); // rule files this run changed
const revertAll = () => {
  for (const id of touched) revertRule(id);
  touched.clear();
};
if (dry) cleanup.push(revertAll);

let sites = loadSites().filter((s) => !args.site || s.id === args.site);
if (!sites.length) {
  note(`no site ${args.site}`);
  await finish(1);
}
report.sites = sites.length;

if (args.break) {
  if (!dry) {
    note("--break needs --dry-run");
    await finish(1);
  }
  const [siteId, elId] = args.break.split(":");
  const rule = readRule(siteId);
  const el = rule.elements.find((e) => e.id === elId);
  el.selectors = el.selectors.map((s) => s.replace(/"([^"]+)"/g, '"$1-renamed"').replace(/^([a-z]+-[a-z-]+)/, "$1-renamed"));
  writeFileSync(ruleFile(siteId), `${JSON.stringify(rule, null, 2)}\n`);
  touched.add(siteId);
  note(`broke ${siteId}:${elId} on purpose`);
}

// b. Build, then check: Chromium logged out, Firefox logged out, Firefox signed in.
const build = await buildTest();
if (build.code) {
  note(`build failed: ${build.why}`);
  report.stillBroken = ["build"];
  await finish(1);
}

// Signed in only for the sites `signed_in_sites` in personal.json names (none by default).
const signedInSites = sites.filter((s) => cfg.signedInSites.includes(s.id));
async function withSignedIn(fn, only = null) {
  const list = signedInSites.filter((s) => !only || only.includes(s.id));
  if (!cfg.cookieProfile || args["no-signed-in"] || !list.length) return null;
  let copy = null;
  let session = null;
  try {
    copy = await copySignedInProfile(cfg.cookieProfile, sites, list.map((s) => s.id));
    // No add-on here: the check installs it after its plain pass, and repairs need none.
    session = await firefoxSession({ profileDir: copy.dir, binary: cfg.firefox });
    return await fn(session, copy);
  } catch (e) {
    note(`signed-in check failed: ${String(e).split("\n")[0].slice(0, 80)}`);
    return null;
  } finally {
    await session?.close();
    copy?.remove();
  }
}

async function checkAll(only = null) {
  const list = only ? sites.filter((s) => only.includes(s.id)) : sites;
  const chrome = await chromiumLive(sites, { only: list.length === 1 ? list[0].id : (args.site ?? null), out: `test-results/nightly/live${only ? "-recheck" : ""}` });
  if (chrome.error) note(chrome.error);
  const ff = args["no-firefox"] ? { results: null } : await firefoxLive(sites, { only: list.length === 1 ? list[0].id : (args.site ?? null), firefox: cfg.firefox });
  if (ff.error) note(ff.error);
  const signed = await withSignedIn((session) => signedInCheck(session, list.filter((s) => cfg.signedInSites.includes(s.id)), { addon: resolve("apps/extension/dist-test/firefox") }), list.map((s) => s.id));
  const pick = (r) => (r ? Object.fromEntries(Object.entries(r).filter(([id]) => list.some((s) => s.id === id))) : null);
  return { merged: mergeOutcomes(["chromium", pick(chrome.results)], ["firefox", pick(ff.results)], ["signed-in", pick(signed?.results)]), chrome, signed };
}

const first = await checkAll();
const merged = first.merged;
const outcome = (id) => merged[id]?.outcome ?? "not-checked";
report.passed = sites.filter((s) => outcome(s.id) === "pass").length;
const broken = sites.filter((s) => outcome(s.id) === "broken").map((s) => s.id);
report.broken = broken.length;
const inconclusive = sites.filter((s) => ["inconclusive", "not-checked"].includes(outcome(s.id))).map((s) => s.id);
if (inconclusive.length) note(`inconclusive ${inconclusive.join(" ")}`);
if (first.signed) note(`signed in: ${signedInSites.map((s) => s.id).join(" ")}`);
console.log(`[nightly] broken: ${broken.join(", ") || "none"}`);
for (const id of broken) for (const f of merged[id].failures) console.log(`[nightly]   ${id} [${f.source} ${f.viewport} ${f.path}] ${f.text}`);

// Last-good baselines for every logged-out probe that passed.
const chromeRes = first.chrome.results ?? {};
const probePassed = (id, path, viewport) => {
  if (args.break && id === args.break.split(":")[0]) return false;
  const r = chromeRes[id];
  return !!r && !r.failures.some((f) => f.path === path && f.viewport === viewport) && r.outcome !== "inconclusive";
};
const saved = await captureLoggedOutBaselines(sites, probePassed).catch((e) => {
  note(`baseline capture failed: ${String(e).slice(0, 60)}`);
  return 0;
});
console.log(`[nightly] saved ${saved} logged-out baselines`);

// c. Scripted repair of elements whose selectors match nothing.
const snapshots = {}; // site -> sanitized snapshot paths for the agent
async function scriptedRepair(siteIds) {
  const repaired = new Set();
  const groups = new Map(); // mode|viewport|site|path -> element ids
  for (const id of siteIds) {
    for (const f of merged[id].failures) {
      if (f.kind !== "missing" || !f.element) continue;
      const mode = f.source === "signed-in" ? "signed-in" : "logged-out";
      if (f.source === "firefox") continue;
      const k = `${mode}|${f.viewport}|${id}|${f.path}`;
      if (!groups.has(k)) groups.set(k, new Set());
      groups.get(k).add(f.element);
    }
  }
  const runGroup = async (session, mode, viewport, siteId, path, elementIds) => {
    const site = readRule(siteId);
    const pages = protectedPages(site);
    const open = await session.open(`https://${site.hosts[0]}${path}`);
    if (open.error) return;
    if (site.walls?.length && (await session.run("anyMatch", { selectors: site.walls }))) return;
    const snap = await saveBrokenSnapshot(session, site, path, { mode, viewport });
    if (snap) (snapshots[siteId] ??= []).push(snap);
    for (const elementId of elementIds) {
      const element = site.elements.find((e) => e.id === elementId);
      const lastGood = loadLastGood(siteId, elementId, viewport, path, mode);
      if (mode === "signed-in" && !lastGood) {
        console.log(`[nightly] ${siteId}:${elementId} signed in, no baseline: left for the agent`);
        continue;
      }
      if (await session.run("anyMatch", { selectors: element.selectors })) continue; // came back
      const otherPages = [...pages].filter(([p]) => p !== path).map(([p, selectors]) => ({ url: `https://${site.hosts[0]}${p}`, selectors }));
      // Subscriptions and search must keep their main content, whatever the protected list says.
      for (const keep of [site.subscriptionsPath, site.searchUrl ? `${site.searchUrl}music` : null]) {
        if (!keep || keep === path) continue;
        const existing = otherPages.find((o) => o.url === `https://${site.hosts[0]}${keep}`);
        if (existing) existing.keep = true;
        else otherPages.push({ url: `https://${site.hosts[0]}${keep}`, selectors: [], keep: true });
      }
      const r = await findRepair(session, { element, lastGood, protectedHere: pages.get(path) ?? [], otherPages, allowAria: mode !== "signed-in" });
      // findRepair may have navigated away for the other protected pages.
      await session.open(`https://${site.hosts[0]}${path}`);
      if (!r.best) {
        console.log(`[nightly] ${siteId}:${elementId} no repair (${r.reason})`);
        continue;
      }
      console.log(`[nightly] ${siteId}:${elementId} -> ${r.best.selector} (score ${r.best.score}, ${r.best.count} match)`);
      if (addSelector(siteId, elementId, r.best.selector)) {
        touched.add(siteId);
        repaired.add(siteId);
      }
    }
  };
  for (const key of [...groups.keys()].sort()) {
    const [mode, viewport, siteId, path] = key.split("|");
    if (mode === "logged-out") {
      const session = await chromiumSession({ viewport });
      try {
        await runGroup(session, mode, viewport, siteId, path, groups.get(key));
      } catch (e) {
        console.log(`[nightly] repair of ${siteId} failed: ${String(e).split("\n")[0].slice(0, 100)}`);
      } finally {
        await session.close();
      }
    }
  }
  const signedKeys = [...groups.keys()].filter((k) => k.startsWith("signed-in|"));
  if (signedKeys.length) {
    await withSignedIn(async (session) => {
      for (const key of signedKeys) {
        const [mode, viewport, siteId, path] = key.split("|");
        await runGroup(session, mode, viewport, siteId, path, groups.get(key)).catch((e) => console.log(`[nightly] signed-in repair of ${siteId} failed: ${String(e).slice(0, 80)}`));
      }
    });
  }
  return [...repaired];
}

const recheckSources = {};
/** Rebuilds and re-checks `ids`; returns the ones that now pass. Reverts the rest. */
async function recheck(ids, how) {
  if (!ids.length) return [];
  if ((await buildTest()).code) {
    note(`build failed after ${how} repair`);
    for (const id of ids) revertRule(id);
    await buildTest();
    return [];
  }
  const passing = [];
  for (const id of ids) {
    const r = (await checkAll([id])).merged[id];
    recheckSources[id] = r?.sources ?? {};
    if (r?.outcome === "pass") passing.push(id);
    else {
      console.log(`[nightly] ${id} still ${r?.outcome ?? "unchecked"} after ${how} repair: reverting`);
      revertRule(id);
      touched.delete(id);
    }
  }
  if (passing.length !== ids.length) await buildTest();
  return passing;
}

let stillBroken = [...broken];
const fixedScript = await recheck(await scriptedRepair(broken), "scripted");
for (const id of fixedScript) markVerified(id, { signedIn: recheckSources[id]?.["signed-in"] === "pass" });
report.repairedScript = fixedScript;
stillBroken = stillBroken.filter((id) => !fixedScript.includes(id));

// d. One agent for whatever is left, if the weekly pace allows it.
let agentRan = false;
if (stillBroken.length) {
  if (args["no-agent"]) note("agent off (--no-agent)");
  else if (dry) note(`agent skipped in dry-run for ${stillBroken.join(" ")}`);
  else {
    const gate = await paceGate(cfg.pace);
    if (!gate.allowed) note(`agent skipped: ${gate.why}`);
    else {
      const failures = Object.fromEntries(stillBroken.map((id) => [id, merged[id].failures]));
      for (const id of stillBroken) (snapshots[id] ??= []).push(...(first.chrome.out ? [`${first.chrome.out}/${id}-desktop.json`, `${first.chrome.out}/${id}-mobile.json`].filter(existsSync) : []));
      const before = Object.fromEntries(stillBroken.map((id) => [id, readRule(id)]));
      const r = await runAgent(agentPrompt(failures, { snapshots }), { model: cfg.model, maxTurns: 40, timeoutMin: 30 });
      agentRan = true;
      note(`agent ${r.timedOut ? "timed out" : `exit ${r.code}`}`);
      // Undo anything outside the allowed files, and any weakened rule.
      const ok = allowedFiles(stillBroken);
      for (const f of changedFiles()) {
        if (ok(f)) continue;
        try {
          git("checkout", "--", f);
        } catch {
          rmSync(f, { force: true, recursive: true });
        }
        note(`agent edit outside its files undone`);
      }
      const changedSites = [];
      for (const id of stillBroken) {
        let after;
        try {
          after = readRule(id);
        } catch {
          revertRule(id);
          continue;
        }
        if (JSON.stringify(after) === JSON.stringify(before[id])) continue;
        const why = weakened(before[id], after);
        if (why.length) {
          note(`agent change to ${id} weakened the rule: undone`);
          revertRule(id);
          git("checkout", "--", `tests/fixtures/${id}`);
          continue;
        }
        touched.add(id);
        changedSites.push(id);
      }
      const fixedAgent = await recheck(changedSites, "agent");
      report.repairedAgent = fixedAgent;
      stillBroken = stillBroken.filter((id) => !fixedAgent.includes(id));
      for (const id of changedSites.filter((x) => !fixedAgent.includes(x))) {
        try {
          git("checkout", "--", `tests/fixtures/${id}`);
        } catch {}
      }
    }
  }
}

// Full test suite before anything is kept.
const repairedAll = [...report.repairedScript, ...report.repairedAgent];
if (repairedAll.length) {
  // Fresh baselines for repaired sites.
  await captureLoggedOutBaselines(sites.filter((s) => repairedAll.includes(s.id)), () => true).catch(() => 0);
  const suite = [
    ["vitest", process.execPath, ["node_modules/vitest/vitest.mjs", "run"]],
    ["tsc", process.execPath, ["node_modules/typescript/bin/tsc", "--noEmit", "-p", "tsconfig.json"]],
    ["e2e", process.execPath, ["node_modules/@playwright/test/cli.js", "test", "--project=e2e"]],
  ];
  for (const [name, cmd, a] of suite) {
    const r = await sh(cmd, a, { timeoutMin: 20 });
    if (r.code) {
      note(`${name} failed: repairs undone`);
      revertAll();
      for (const id of repairedAll) {
        try {
          git("checkout", "--", `tests/fixtures/${id}`);
        } catch {}
      }
      await buildTest();
      stillBroken = [...new Set([...stillBroken, ...repairedAll])];
      report.repairedScript = [];
      report.repairedAgent = [];
      break;
    }
  }
}
report.stillBroken = stillBroken;

// e. Commit, push and reinstall.
const kept = [...report.repairedScript, ...report.repairedAgent];
if (kept.length && !dry) {
  const files = changedFiles().filter(allowedFiles(kept));
  git("add", "--", ...files);
  const diff = git("diff", "--cached");
  const hits = leakHits(diff, personal.leak_patterns ?? []);
  if (hits.length) {
    note(`commit refused: leak check hit (${hits.length})`);
    git("reset", "-q");
    revertAll();
    report.stillBroken = [...new Set([...stillBroken, ...kept])];
    report.repairedScript = [];
    report.repairedAgent = [];
  } else {
    const msg = [
      `Nightly: repair ${kept.join(", ")}`,
      "",
      report.repairedScript.length ? `Repaired by script: ${report.repairedScript.join(", ")}.` : null,
      report.repairedAgent.length ? `Repaired by agent: ${report.repairedAgent.join(", ")}.` : null,
      "Old selectors kept. Live checks, unit, type and e2e tests passed.",
      ...(report.repairedAgent.length ? ["", "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"] : []),
    ].filter((l) => l !== null).join("\n");
    execFileSync("git", ["commit", "-q", "-F", "-"], { input: msg });
    report.commit = git("rev-parse", "--short", "HEAD");
    touched.clear();
    if (args["no-push"]) note("not pushed (--no-push)");
    else {
      try {
        git("push", "origin", "HEAD:main");
        note("pushed");
      } catch {
        note("push failed");
      }
    }
    const install = "scripts/personal/install.py";
    if (existsSync(install)) {
      const help = await sh("py", ["-3.12", install, "--help"], { timeoutMin: 2, quiet: true });
      if (help.out.includes("--skip-unchanged")) {
        const r = await sh("py", ["-3.12", install, "--skip-unchanged"], { timeoutMin: 10 });
        note(r.code ? "reinstall failed" : "reinstalled");
      } else note("install.py has no --skip-unchanged: not reinstalled");
    } else note("no install.py: not reinstalled");
  }
} else if (kept.length && dry) {
  note(`dry-run: would commit ${kept.join(" ")}`);
}

if (agentRan) note("one agent used");
await finish(report.stillBroken.length ? 1 : 0);
