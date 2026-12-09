// Small pure helpers for the nightly: parsing check output, the usage gate, the leak grep,
// the never-weaken guard and the CSV line. Unit-tested in util.test.mjs.
import { homedir, userInfo } from "node:os";

/**
 * Normalizes tests/live/run.mjs results.json (sites.<id>.probes[]) or tests/firefox/live.mjs
 * JSON (sites.<id>.pages[] with reasons[]) into
 *   { siteId: { outcome, failures: [{ element, kind, path, viewport, text }] } }
 * kind is "missing" (no selector matches), "visible" (not hidden), "protected" (protected UI
 * hidden) or "other".
 */
export function parseChromiumResults(summary, sites) {
  const out = {};
  for (const [id, v] of Object.entries(summary?.sites ?? {})) {
    const site = sites.find((s) => s.id === id);
    const failures = [];
    for (const p of v.probes ?? v.pages ?? []) {
      if (p.outcome !== "broken") continue;
      const parts = Array.isArray(p.reasons) ? p.reasons : String(p.reason ?? "").split(/;\s*/);
      // Notes such as "Search: not on the page" ride along with real failures; skip them.
      for (const part of parts.filter((x) => x && !/: not on the page$/.test(x))) failures.push({ ...classify(part, site), path: p.path, viewport: p.viewport ?? "desktop", text: part });
      for (const m of p.missing ?? []) failures.push({ element: m, kind: "missing", path: p.path, viewport: p.viewport ?? "desktop", text: `${m}: missing` });
    }
    out[id] = { outcome: v.outcome, failures: dedupe(failures) };
  }
  return out;
}

function classify(part, site) {
  let m = part.match(/^([\w-]+): no selector matches/);
  if (m) return { element: m[1], kind: "missing" };
  m = part.match(/^([\w-]+): still visible/);
  if (m) return { element: m[1], kind: "visible" };
  m = part.match(/^(.+?): hidden by Algone/);
  if (m) return { element: null, kind: "protected", label: m[1] };
  m = part.match(/^\/\S*: ([\w-]+) still visible/);
  if (m) return { element: m[1], kind: "visible" };
  m = part.match(/^\/\S*: ([\w-]+) not on the page/);
  if (m && site?.elements.some((e) => e.id === m[1])) return { element: m[1], kind: "missing" };
  m = part.match(/^\/\S*: (.+) was hidden/);
  if (m) return { element: null, kind: "protected", label: m[1] };
  return { element: null, kind: "other" };
}

const dedupe = (list) => {
  const seen = new Set();
  return list.filter((f) => {
    const k = `${f.element}|${f.kind}|${f.path}|${f.viewport}|${f.text}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
};

/** Parses tests/firefox/live.mjs output lines: "<site> <status> <path: detail; ...>". */
export function parseFirefoxOutput(text, sites) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^(\S+)\s+(pass|broken|inconclusive)\s*(.*)$/);
    if (!m || !sites.some((s) => s.id === m[1])) continue;
    const site = sites.find((s) => s.id === m[1]);
    const failures = m[2] === "broken"
      ? m[3].split(/;\s*/).filter(Boolean).map((part) => {
        const path = part.match(/^(\/\S*):/)?.[1] ?? null;
        const c = classify(part, site);
        // "not on the page" is only inconclusive in Firefox, never a repair target on its own.
        return { ...(c.kind === "missing" ? { element: c.element, kind: "other" } : c), path, viewport: "desktop", text: part };
      }).filter((f) => !/not on the page|login or bot wall|not found$/.test(f.text))
      : [];
    out[m[1]] = { outcome: m[2], failures };
  }
  return out;
}

/** Folds several check results into one outcome per site. */
export function mergeOutcomes(...results) {
  const out = {};
  for (const [source, r] of results.filter(([, r]) => r)) {
    for (const [id, v] of Object.entries(r)) {
      const cur = (out[id] ??= { outcome: "not-checked", failures: [], sources: {} });
      cur.sources[source] = v.outcome;
      cur.failures.push(...v.failures.map((f) => ({ ...f, source })));
      const rank = { broken: 3, pass: 2, inconclusive: 1, "not-checked": 0 };
      if (rank[v.outcome] > rank[cur.outcome]) cur.outcome = v.outcome;
    }
  }
  return out;
}

/**
 * Reads `pace.py --check` output. The nightly's one agent may run only AHEAD or ON PACE, never
 * at RESERVE (85%+), the hard stop (95%+) or BEHIND, and not when the pace allows 0 agents.
 */
export function parsePace(text) {
  const t = String(text ?? "").trim();
  const status = t.match(/^(AHEAD|ON PACE|BEHIND|RESERVE|HARD STOP|STOP)/i)?.[1]?.toUpperCase() ?? "UNKNOWN";
  const upTo = t.match(/up to (\d+)/i);
  const n = upTo ? Number(upTo[1]) : null;
  const used = Number(t.match(/used (\d+)%/i)?.[1] ?? NaN);
  const allowed = (status === "AHEAD" || status === "ON PACE") && !/reserve|hard stop/i.test(t) && (n === null || n >= 1) && !(used >= 85);
  return { status, allowed, upTo: n, used: Number.isNaN(used) ? null : used };
}

/** Added lines of a diff that look like private data. Returns the offending reasons, never the text. */
export function leakHits(diff, extra = []) {
  const user = (() => {
    try {
      return userInfo().username;
    } catch {
      return null;
    }
  })();
  const home = homedir();
  const patterns = [
    [/cookie/i, "cookie"],
    [/token/i, "token"],
    [/@gmail|@outlook|@hotmail|@yahoo|@icloud/i, "mail domain"],
    [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/, "email"],
    [/[A-Za-z]:[\\/]+Users[\\/]/i, "user folder path"],
    [/sk-ant-|ghp_|github_pat_|xox[bp]-/, "secret-looking string"],
    ...(user && user.length >= 3 ? [[new RegExp(user.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), "user name"]] : []),
    ...(home ? [[new RegExp(home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\\/g, "[\\\\/]+"), "i"), "home path"]] : []),
    ...extra.filter(Boolean).map((p) => [new RegExp(String(p).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"), "personal pattern"]),
  ];
  const hits = [];
  String(diff).split(/\r?\n/).forEach((line, i) => {
    if (!line.startsWith("+") || line.startsWith("+++")) return;
    for (const [re, why] of patterns) if (re.test(line)) hits.push(`line ${i + 1}: ${why}`);
  });
  return hits;
}

/**
 * Reasons a changed rule file is weaker than before: a selector, element, protected entry or
 * probe removed, an element made "extra", or a probe's expectations narrowed.
 */
export function weakened(before, after) {
  const why = [];
  const byId = (list) => new Map((list ?? []).map((e) => [e.id, e]));
  const nb = byId(after.elements);
  for (const e of before.elements ?? []) {
    const n = nb.get(e.id);
    if (!n) {
      why.push(`element ${e.id} removed`);
      continue;
    }
    for (const s of e.selectors) if (!n.selectors.includes(s)) why.push(`${e.id}: selector removed`);
    if (e.class === "algorithmic" && n.class !== "algorithmic") why.push(`${e.id}: no longer hidden by default`);
    if (JSON.stringify(e.routes ?? null) !== JSON.stringify(n.routes ?? null)) why.push(`${e.id}: routes changed`);
  }
  const key = (p) => JSON.stringify(p);
  const protAfter = new Set((after.protected ?? []).map(key));
  for (const p of before.protected ?? []) if (!protAfter.has(key(p))) why.push(`protected ${p.label} changed`);
  for (const p of before.probes ?? []) {
    const n = (after.probes ?? []).find((x) => x.path === p.path && (x.viewport ?? "desktop") === (p.viewport ?? "desktop"));
    if (!n) why.push(`probe ${p.path} removed`);
    else if (p.expect.some((id) => !n.expect.includes(id)) || (p.live && !n.live)) why.push(`probe ${p.path} narrowed`);
  }
  if ((after.retired ?? []).some((id) => !(before.retired ?? []).includes(id))) why.push("element retired");
  for (const w of before.walls ?? []) if (!(after.walls ?? []).includes(w)) why.push("wall removed");
  return why;
}

/** Takes paths and the user name out of a note, so the log never holds them. */
export function scrub(text) {
  let s = String(text ?? "");
  s = s.replace(/[A-Za-z]:[\\/][^\s,;)]*/g, "<path>").replace(/(?:^|\s)\/(?:[^\s/]+\/)+[^\s,;)]*/g, " <path>");
  try {
    const user = userInfo().username;
    if (user && user.length >= 3) s = s.replace(new RegExp(user.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "<user>");
  } catch {}
  return s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/g, "<email>");
}

export const CSV_HEADER = "date,time,sites,passed,broken,repaired_script,repaired_agent,still_broken,commit,notes";

/** One CSV line. Lists are joined with ";", and notes are cut to safe characters. */
export function csvLine(r, now = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  const list = (l) => (l ?? []).join(";");
  const clean = (s) => String(s ?? "").replace(/[^A-Za-z0-9 ;:=._/()+%-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);
  const cell = (v) => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [date, time, r.sites, r.passed, r.broken, list(r.repairedScript), list(r.repairedAgent), list(r.stillBroken), r.commit ?? "", clean(r.notes)].map(cell).join(",");
}
