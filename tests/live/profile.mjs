// Builds a throwaway signed-in Firefox profile from a real one, for the signed-in checks.
// Only the chosen sites' cookies and site storage are copied. The source profile is only
// read (SQLite backup API, plain file copies), so it can stay open.
//
//   node tests/live/profile.mjs --sites youtube,reddit,twitch [--from <firefox profile>] [--out <dir>]
//   node tests/live/profile.mjs --clean <dir>
//
// --from defaults to "cookie_profile" in %LOCALAPPDATA%\Algone\personal.json.
// Everything copied is secret: the checks never print it, and callers delete the copy.
// WARNING: sites can end a session they see from a new browser. On 2026-12-08 runs with
// copied cookies were followed by the real browser being signed out. The live checks
// therefore need --accept-signout next to --signed-in.
import { backup, DatabaseSync } from "node:sqlite";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { loadSites } from "./sites.mjs";

/** Sign-in for these sites also lives on another domain. */
const EXTRA_DOMAINS = { youtube: ["google.com", "youtube.com"] };

const registrable = (host) => host.split(".").slice(-2).join(".");

/** Cookie domains include sign-in domains; storage is copied only for the sites' own domains. */
export function domainsFor(siteIds, { extra = true } = {}, sites = loadSites()) {
  const out = new Set();
  for (const id of siteIds) {
    const site = sites.find((s) => s.id === id);
    if (!site) throw new Error(`unknown site ${id}`);
    for (const h of site.hosts) out.add(registrable(h));
    if (extra) for (const d of EXTRA_DOMAINS[id] ?? []) out.add(d);
  }
  return [...out];
}

export function defaultSourceProfile() {
  const file = join(process.env.LOCALAPPDATA ?? "", "Algone", "personal.json");
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")).cookie_profile;
  } catch {
    return undefined;
  }
}

const matches = (host, domains) => {
  const h = host.replace(/^\./, "");
  return domains.some((d) => h === d || h.endsWith(`.${d}`));
};

/** Firefox stores expiry in seconds (older) or milliseconds (newer). */
const toSeconds = (expiry) => (expiry > 1e11 ? Math.floor(expiry / 1000) : expiry);
const SAME_SITE = { 0: "None", 1: "Lax", 2: "Strict" };

/**
 * Copies cookies and storage for the given sites into a new profile directory.
 * Returns { dir, cookies, cleanup }, where cookies are in Playwright's format
 * (unpartitioned only) for importing into Chromium.
 */
export async function makeSignedInProfile({ from = defaultSourceProfile(), sites: siteIds, out } = {}) {
  if (!from || !existsSync(join(from, "cookies.sqlite"))) {
    throw new Error("No source profile with cookies.sqlite. Pass --from <firefox profile dir> or set cookie_profile in personal.json.");
  }
  const domains = domainsFor(siteIds);
  const dir = out ? resolve(out) : mkdtempSync(join(tmpdir(), "algone-signed-in-"));
  mkdirSync(dir, { recursive: true });

  const src = new DatabaseSync(join(from, "cookies.sqlite"), { readOnly: true });
  const dest = join(dir, "cookies.sqlite");
  await backup(src, dest);
  src.close();

  const db = new DatabaseSync(dest);
  const rows = db.prepare("SELECT id, host, originAttributes FROM moz_cookies").all();
  const drop = db.prepare("DELETE FROM moz_cookies WHERE id = ?");
  for (const r of rows) if (!matches(r.host, domains)) drop.run(r.id);
  const kept = db
    .prepare("SELECT name, value, host, path, expiry, isSecure, isHttpOnly, sameSite, originAttributes FROM moz_cookies")
    .all();
  db.exec("VACUUM");
  db.close();

  const now = Math.floor(Date.now() / 1000);
  const cookies = kept
    .filter((c) => !c.originAttributes && toSeconds(c.expiry) > now)
    .map((c) => {
      const sameSite = SAME_SITE[c.sameSite] ?? "Lax";
      return {
        name: c.name,
        value: c.value,
        domain: c.host,
        path: c.path || "/",
        expires: toSeconds(c.expiry),
        httpOnly: !!c.isHttpOnly,
        secure: !!c.isSecure || sameSite === "None",
        sameSite,
      };
    });

  // Site storage (localStorage, IndexedDB): only first-party folders for the chosen hosts.
  const own = domainsFor(siteIds, { extra: false });
  const storage = join(from, "storage", "default");
  if (existsSync(storage)) {
    for (const name of readdirSync(storage)) {
      const m = /^https\+\+\+([^^]+)$/.exec(name);
      if (!m || !matches(m[1], own)) continue;
      try {
        cpSync(join(storage, name), join(dir, "storage", "default", name), { recursive: true });
      } catch {
        // A file the browser holds locked is skipped; cookies carry the sign-in.
      }
    }
  }

  writeFileSync(join(dir, "user.js"), [
    'user_pref("browser.shell.checkDefaultBrowser", false);',
    'user_pref("browser.aboutwelcome.enabled", false);',
    'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
    'user_pref("toolkit.telemetry.reportingpolicy.firstRun", false);',
    'user_pref("browser.startup.homepage_override.mstone", "ignore");',
    'user_pref("app.update.enabled", false);',
    'user_pref("media.autoplay.default", 5);',
    "",
  ].join("\n"));

  return { dir, cookies, domains, cleanup: () => rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 500 }) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { values: a } = parseArgs({
    options: { from: { type: "string" }, sites: { type: "string" }, out: { type: "string" }, clean: { type: "string" } },
  });
  if (a.clean) {
    rmSync(a.clean, { recursive: true, force: true });
    console.log("removed");
  } else {
    const ids = (a.sites ?? "youtube,reddit,twitch").split(",").filter(Boolean);
    const p = await makeSignedInProfile({ from: a.from, sites: ids, out: a.out });
    // Prints only the new directory and counts, never a cookie.
    console.log(JSON.stringify({ dir: p.dir, domains: p.domains, cookies: p.cookies.length }));
  }
}
