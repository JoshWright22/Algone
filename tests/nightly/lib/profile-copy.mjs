// A throwaway Firefox profile holding only the cookies and site storage of the supported sites,
// copied from a signed-in profile. The original is only ever opened read-only, and SQLite files
// are copied with SQLite's backup API so a running Firefox cannot hand us a torn file.
// Everything copied is secret: it lives in a temp folder and is deleted by remove().
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";

/**
 * Domains whose sessions get revoked or rotated when seen from another browser. They are copied
 * only for a site the allow-list names, and google.com never (no site needs it).
 */
export const SENSITIVE = {
  youtube: ["youtube.com", "google.com"],
  x: ["x.com", "twitter.com"],
  instagram: ["instagram.com"],
  facebook: ["facebook.com"],
  threads: ["threads.com", "threads.net"],
  tiktok: ["tiktok.com"],
  twitch: ["twitch.tv"],
  discord: ["discord.com"],
};
const NEVER = ["google.com", "googleusercontent.com", "gstatic.com"];

/**
 * Registrable domains of the allowed sites' own hosts (www.youtube.com -> youtube.com). Consent
 * and login hosts (auxHosts) are never included, and a sensitive domain only for its own site.
 */
export function siteDomains(sites, allowed = sites.map((s) => s.id)) {
  const out = new Set();
  for (const s of sites.filter((x) => allowed.includes(x.id))) {
    for (const h of s.hosts) {
      const parts = h.split(".");
      out.add(parts.slice(-2).join(".") === "co.uk" || parts.slice(-2).join(".") === "net.au" ? parts.slice(-3).join(".") : parts.slice(-2).join("."));
    }
  }
  // A sensitive domain belongs only to its own site, and some are never copied.
  for (const d of [...out]) {
    const owner = Object.entries(SENSITIVE).find(([, list]) => list.includes(d))?.[0];
    if (NEVER.includes(d) || (owner && !allowed.includes(owner))) out.delete(d);
  }
  return [...out];
}

const hostMatches = (host, domains) => {
  const h = host.replace(/^\./, "").toLowerCase();
  return domains.some((d) => h === d || h.endsWith(`.${d}`));
};

async function copyDb(src, dest) {
  try {
    const db = new DatabaseSync(src, { readOnly: true });
    try {
      await backup(db, dest);
    } finally {
      db.close();
    }
  } catch {
    // Locked by a running Firefox: back up from a private copy of the file and its WAL instead.
    const tmp = mkdtempSync(join(tmpdir(), "algone-db-"));
    try {
      copyFileSync(src, join(tmp, "db.sqlite"));
      if (existsSync(`${src}-wal`)) copyFileSync(`${src}-wal`, join(tmp, "db.sqlite-wal"));
      const db = new DatabaseSync(join(tmp, "db.sqlite"));
      try {
        await backup(db, dest);
      } finally {
        db.close();
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}

/** storage/default folder names look like "https+++www.youtube.com" or "https+++www.youtube.com^userContextId=1". */
const originHost = (folder) => folder.replace(/^https?\+\+\+/, "").split(/[\^+]/)[0];

function copyTree(src, dest) {
  mkdirSync(dest, { recursive: true });
  for (const name of readdirSync(src)) {
    const s = join(src, name);
    const d = join(dest, name);
    if (statSync(s).isDirectory()) copyTree(s, d);
    else if (!/\.sqlite-(wal|shm)$|\.lock$/.test(name)) copyFileSync(s, d);
  }
}

/**
 * Copies cookies and storage of the `allowed` sites (ids; there is no default) from `profile`
 * into a new temp profile. Returns { dir, cookies, origins, remove() }.
 */
export async function copySignedInProfile(profile, sites, allowed) {
  if (!Array.isArray(allowed) || !allowed.length) throw new Error("no sites allowed for a signed-in copy");
  const domains = siteDomains(sites, allowed);
  if (!domains.length) throw new Error("the allowed sites have no domains to copy");
  const dir = mkdtempSync(join(tmpdir(), "algone-signed-in-"));
  const remove = () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  try {
    let cookies = 0;
    const cookieDb = join(profile, "cookies.sqlite");
    if (existsSync(cookieDb)) {
      await copyDb(cookieDb, join(dir, "cookies.sqlite"));
      const db = new DatabaseSync(join(dir, "cookies.sqlite"));
      try {
        // Keep only the supported sites' cookies.
        const hosts = db.prepare("SELECT DISTINCT host FROM moz_cookies").all().map((r) => r.host);
        const drop = db.prepare("DELETE FROM moz_cookies WHERE host = ?");
        for (const h of hosts) if (!hostMatches(h, domains)) drop.run(h);
        cookies = db.prepare("SELECT count(*) AS n FROM moz_cookies").get().n;
        db.exec("VACUUM");
      } finally {
        db.close();
      }
    }
    const origins = [];
    const storage = join(profile, "storage", "default");
    if (existsSync(storage)) {
      for (const folder of readdirSync(storage)) {
        if (!hostMatches(originHost(folder), domains)) continue;
        const src = join(storage, folder);
        const dest = join(dir, "storage", "default", folder);
        try {
          copyTree(src, dest);
          // Copy SQLite files again through the backup API, over the plain copies.
          const redo = async (s, d) => {
            for (const name of readdirSync(s)) {
              const sp = join(s, name);
              if (statSync(sp).isDirectory()) await redo(sp, join(d, name));
              else if (/\.sqlite$/.test(name)) {
                rmSync(join(d, name), { force: true });
                await copyDb(sp, join(d, name));
              }
            }
          };
          await redo(src, dest);
          origins.push(folder);
        } catch {
          // A folder Firefox is writing right now: skip it, cookies are what matter.
        }
      }
    }
    // A quiet profile: no first-run pages, no updates, no telemetry.
    writeFileSync(join(dir, "user.js"), [
      'user_pref("browser.shell.checkDefaultBrowser", false);',
      'user_pref("browser.aboutwelcome.enabled", false);',
      'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
      'user_pref("toolkit.telemetry.enabled", false);',
      'user_pref("app.update.auto", false);',
      'user_pref("browser.sessionstore.resume_from_crash", false);',
      'user_pref("signon.rememberSignons", false);',
      // Silent, always: no test page may play sound.
      'user_pref("media.volume_scale", "0.0");',
      'user_pref("media.autoplay.default", 5);',
      'user_pref("media.autoplay.blocking_policy", 2);',
      "",
    ].join("\n"));
    return { dir, cookies, origins: origins.length, remove };
  } catch (e) {
    remove();
    throw e;
  }
}
