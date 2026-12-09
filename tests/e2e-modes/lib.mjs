// Shared harness for the real-browser PC mode tests (Windows, Firefox Developer Edition).
//
// Everything runs on COPIES of the installed mode profiles in a temp folder. The real profiles,
// the real mode file and the real `algone_mode` host are only read, never written or launched.
// install.py runs against the copies with a temp personal.json (its --config flag), a temp mode
// file and a test host name, exactly as it runs for real.
//
// Every browser is muted and runs uBlock Origin (already in the copied profiles, or a read-only
// copy of the money profile's uBlock XPI installed as a temporary add-on).
//
// Output that could carry signed-in details (page addresses, titles) is never printed; callers
// print only path names and pass/fail. JSON results go to test-results/ (git-ignored).
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import vm from "node:vm";
import { Builder } from "selenium-webdriver";
import firefox from "selenium-webdriver/firefox.js";

export const EXT_ID = "algone@joshwright22.github.io";
export const UBO_ID = "uBlock0@raymondhill.net";
export const KEY_ROOT = "HKCU\\Software\\Mozilla\\NativeMessagingHosts";
export const SWITCH_LIMIT_MS = 35_000;

/** Muted, no autoplay: Josh heard a Twitch ad from a test browser once (12/08). */
export const MUTE_PREFS = {
  "media.volume_scale": "0.0",
  "media.autoplay.default": 5,
  "media.autoplay.blocking_policy": 2,
  "media.autoplay.block-webaudio": true,
};

/** Quiet, repeatable runs. None of these loosen Algone. */
export const QUIET_PREFS = {
  "browser.shell.checkDefaultBrowser": false,
  "browser.startup.page": 0,
  "browser.sessionstore.resume_from_crash": false,
  "browser.aboutwelcome.enabled": false,
  "app.update.enabled": false,
  "app.update.auto": false,
  "datareporting.policy.dataSubmissionEnabled": false,
  "toolkit.telemetry.enabled": false,
  "browser.tabs.warnOnClose": false,
};

const LOCAL = process.env.LOCALAPPDATA ?? "";

/** The installed setup, read only: profile folders, Developer Edition and the uBlock XPI. */
export function realSetup() {
  let cfg = {};
  try {
    cfg = JSON.parse(readFileSync(process.env.ALGONE_PERSONAL ?? join(LOCAL, "Algone", "personal.json"), "utf8"));
  } catch {
    // Defaults below.
  }
  const home = process.env.USERPROFILE ?? "";
  const profiles = { draw: join(home, "Modes", "draw-profile"), money: join(home, "Modes", "money-profile"), fun: join(home, "Modes", "fun-profile"), ...(cfg.profiles ?? {}) };
  const firefoxBin = process.env.FIREFOX_BIN ?? (cfg.firefox && existsSync(cfg.firefox) ? cfg.firefox : join(LOCAL, "Firefox Developer Edition", "firefox.exe"));
  const ubo = cfg.ubo_firefox_xpi ?? join(profiles.money, "extensions", `${UBO_ID}.xpi`);
  return { profiles, firefoxBin, ubo, realModeFile: cfg.mode_file ?? "", realHost: "algone_mode" };
}

export const regHas = (key) => spawnSync("reg", ["query", key], { stdio: "ignore" }).status === 0;
export const regDelete = (key) => spawnSync("reg", ["delete", key, "/f"], { stdio: "ignore" });

/** True when Firefox holds the profile open (parent.lock cannot be opened for writing). */
export function profileLocked(dir) {
  const lock = join(dir, "parent.lock");
  if (!existsSync(lock)) return false;
  const r = spawnSync("powershell", ["-NoProfile", "-Command",
    `try { $s=[IO.File]::Open('${lock.replace(/'/g, "''")}','Open','ReadWrite','None'); $s.Close(); 'free' } catch { 'locked' }`], { encoding: "utf8" });
  return r.stdout.trim() === "locked";
}

// Large or rebuilt-on-start parts of a profile the tests never need.
const SKIP_TOP = new Set(["cache2", "startupCache", "safebrowsing", "crashes", "minidumps", "datareporting",
  "saved-telemetry-pings", "parent.lock", "lock", ".parentlock", "sessionstore-backups", "sessionstore.jsonlz4",
  "shader-cache", "thumbnails"]);
const MAX_SITE_STORAGE = 40 * 1024 * 1024;

const dirSize = (p) => {
  let n = 0;
  for (const e of readdirSync(p, { withFileTypes: true })) {
    const f = join(p, e.name);
    n += e.isDirectory() ? dirSize(f) : statSync(f).size;
  }
  return n;
};

/**
 * Copies a closed profile, leaving out caches and any one site's storage over 40 MB (none of the
 * tested sites keeps that much; sign-ins live in cookies.sqlite and small site storage).
 */
export function copyProfile(src, dst) {
  if (profileLocked(src)) throw new Error(`a mode profile (${basename(src)}) is open in Firefox; close it or skip it`);
  mkdirSync(dst, { recursive: true });
  for (const e of readdirSync(src, { withFileTypes: true })) {
    if (SKIP_TOP.has(e.name)) continue;
    const from = join(src, e.name);
    const to = join(dst, e.name);
    if (e.name === "storage" && e.isDirectory()) {
      cpSync(from, to, {
        recursive: true,
        filter: (f) => {
          const rel = f.slice(from.length + 1).split(/[\\/]/);
          if (rel.length === 2 && rel[0] === "default") {
            try {
              return dirSize(f) <= MAX_SITE_STORAGE;
            } catch {
              return false;
            }
          }
          return true;
        },
      });
    } else {
      cpSync(from, to, { recursive: true });
    }
  }
  // The copy must not carry the real install's pointer: install.py writes the test one.
  return dst;
}

/** A temp workspace: personal.json, mode file and the test host name. */
export function workspace(tag = "e2e") {
  const dir = mkdtempSync(join(tmpdir(), `algone-${tag}-`));
  let hostName = `algone_mode_${tag.replace(/[^a-z0-9_]/g, "_")}`;
  if (regHas(`${KEY_ROOT}\\${hostName}`)) hostName = `${hostName}_${process.pid}`;
  const modeFile = join(dir, "mode.json");
  const setMode = (mode, extra = {}) =>
    writeFileSync(modeFile, JSON.stringify({ mode, since: new Date().toISOString(), ...extra }));
  return { dir, hostName, hostKey: `${KEY_ROOT}\\${hostName}`, modeFile, setMode };
}

/**
 * Runs scripts/personal/install.py against profile copies. `firefox` stays empty so the real
 * Developer Edition's policies.json is never written (the real install already set it), and the
 * profile list goes to a temp profiles.ini.
 */
export function runInstaller(ws, copies, { skipBuild = false, uninstall = false } = {}) {
  const config = join(ws.dir, "state", "personal.json");
  mkdirSync(join(ws.dir, "state"), { recursive: true });
  writeFileSync(config, JSON.stringify({
    mode_file: ws.modeFile,
    profiles: { draw: copies.draw ?? join(ws.dir, "none-draw"), money: copies.money ?? join(ws.dir, "none-money"), fun: copies.fun ?? join(ws.dir, "none-fun") },
    firefox: "",
    nightly_log: "",
    cookie_profile: "",
  }, null, 2));
  const args = ["-3.12", "scripts/personal/install.py", "--config", config, "--profiles", Object.keys(copies).join(","),
    "--host-name", ws.hostName, "--profiles-ini", join(ws.dir, "profiles.ini")];
  if (skipBuild) args.push("--skip-build");
  if (uninstall) args.push("--uninstall");
  const r = spawnSync("py", args, { encoding: "utf8", env: { ...process.env, ALGONE_MODE_FILE: ws.modeFile } });
  return { code: r.status, out: `${r.stdout}\n${r.stderr}` };
}

/** The add-on entry in a (closed or open) profile's extensions.json. */
export function addonEntry(profile, id) {
  try {
    const data = JSON.parse(readFileSync(join(profile, "extensions.json"), "utf8"));
    return data.addons.find((a) => a.id === id) ?? null;
  } catch {
    return null;
  }
}

/**
 * Starts Developer Edition headless on a profile copy, muted, with uBlock Origin.
 * `private: true` makes every window private (permanent private browsing).
 */
export async function launch(profile, { private: priv = false, prefs = {}, args = [], systemAccess = false, firefoxBin = realSetup().firefoxBin, uboXpi = realSetup().ubo, work } = {}) {
  const options = new firefox.Options().addArguments("-headless", "-profile", resolve(profile), ...args).setBinary(firefoxBin)
    .windowSize({ width: 1366, height: 900 });
  for (const [k, v] of Object.entries({ ...QUIET_PREFS, ...MUTE_PREFS, ...(priv ? { "browser.privatebrowsing.autostart": true } : {}), ...prefs })) {
    options.setPreference(k, v);
  }
  const builder = new Builder().forBrowser("firefox").setFirefoxOptions(options);
  if (process.env.GECKODRIVER || systemAccess) {
    // Chrome-context scripts (browser UI tests) need geckodriver to pass Firefox -remote-allow-system-access.
    const service = new firefox.ServiceBuilder(process.env.GECKODRIVER);
    if (systemAccess) service.addArguments("--allow-system-access");
    builder.setFirefoxService(service);
  }
  const driver = await builder.build();
  await driver.sleep(1500);
  // uBlock Origin: active in the copied profile, or a read-only copy as a temporary add-on.
  const ubo = addonEntry(profile, UBO_ID);
  let uboVia = "profile";
  if (!ubo?.active || ubo.userDisabled) {
    const dir = work ?? mkdtempSync(join(tmpdir(), "algone-ubo-"));
    const copy = join(dir, `${UBO_ID}.xpi`);
    if (!existsSync(copy)) {
      copyFileSync(uboXpi, copy);
      chmodSync(copy, 0o444);
    }
    await driver.installAddon(copy, true);
    uboVia = "temporary";
  }
  driver.uboVia = uboVia;
  return driver;
}

/** Waits up to `ms` for `fn` to return truthy; returns the last value. */
export async function until(driver, fn, ms, step = 500) {
  const t0 = Date.now();
  let v = await fn().catch(() => false);
  while (!v && Date.now() - t0 < ms) {
    await driver.sleep(step);
    v = await fn().catch(() => false);
  }
  return v;
}

export const isBlockedUrl = (u) => /^moz-extension:\/\/[^/]+\/blocked\.html\?url=/.test(u ?? "");

/**
 * The profile's own proxy auto-config (a PAC file some mode profiles use as a second, older
 * filter). Returns url -> true when that PAC sends the page to a dead proxy, so the browser shows
 * a network error instead of the site. No PAC: always false.
 */
export function pacFor(profile) {
  let text = "";
  for (const f of ["user.js", "prefs.js"]) {
    try {
      text += readFileSync(join(profile, f), "utf8");
    } catch {
      // Missing file.
    }
  }
  const type = [...text.matchAll(/user_pref\("network\.proxy\.type",\s*(\d+)\)/g)].pop()?.[1];
  const at = [...text.matchAll(/user_pref\("network\.proxy\.autoconfig_url",\s*"([^"]+)"\)/g)].pop()?.[1];
  if (type !== "2" || !at?.startsWith("file:///")) return () => false;
  let src;
  try {
    src = readFileSync(decodeURIComponent(at.slice("file:///".length)), "utf8");
  } catch {
    return () => false;
  }
  const sandbox = {
    dnsDomainIs: (h, d) => h.toLowerCase().endsWith(d.toLowerCase()),
    shExpMatch: (s, p) => new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`).test(s),
    isPlainHostName: (h) => !h.includes("."),
    localHostOrDomainIs: (h, d) => h === d || d.startsWith(`${h}.`),
  };
  vm.createContext(sandbox);
  vm.runInContext(src, sandbox, { timeout: 1000 });
  return (url) => {
    const host = new URL(url).hostname;
    return /PROXY|SOCKS/i.test(String(sandbox.FindProxyForURL(url, host))) && !/DIRECT/i.test(String(sandbox.FindProxyForURL(url, host)));
  };
}

/** "blocked" | "allowed" | "neterror" | "other" for the current tab; `host` is the host the tab should show. */
export async function outcome(driver, host) {
  const u = await driver.getCurrentUrl();
  if (isBlockedUrl(u)) return "blocked";
  if (u.startsWith("about:neterror")) return "neterror";
  // Marionette reports the address that failed, not the error page shown in its place.
  const doc = await driver.executeScript("return document.documentURI").catch(() => "");
  if (typeof doc === "string" && /^about:(neterror|certerror)/.test(doc)) return "neterror";
  try {
    const h = new URL(u).hostname;
    return h === host || h.endsWith(`.${host}`) || host.endsWith(`.${h}`) ? "allowed" : `other:${h}`;
  } catch {
    return "other";
  }
}

/** The path of the current address only: never the query, which can carry the site's own ids. */
export async function pathOf(driver) {
  const u = await driver.getCurrentUrl();
  if (isBlockedUrl(u)) return "blocked.html";
  try {
    return new URL(u).pathname;
  } catch {
    return "?";
  }
}

/** Kills only Firefox processes started on this profile (our copies), in case quit() failed. */
export function killOwn(profile) {
  const p = resolve(profile).replace(/'/g, "''");
  spawnSync("powershell", ["-NoProfile", "-Command",
    `Get-CimInstance Win32_Process -Filter "Name='firefox.exe'" | Where-Object { $_.CommandLine -like '*${p}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
  { stdio: "ignore" });
}

/** Removes the work folder, retrying while Firefox lets go of files. */
export async function removeDir(dir) {
  for (let i = 0; i < 10; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      if (!existsSync(dir)) return true;
    } catch {
      // Still held.
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return !existsSync(dir);
}

export function results(name) {
  const lines = [];
  let failed = 0;
  const check = (label, ok, detail = "") => {
    lines.push({ label, ok: !!ok, detail: String(detail) });
    console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? `  (${detail})` : ""}`);
    if (!ok) failed++;
  };
  const note = (label, detail = "") => {
    lines.push({ label, ok: null, detail: String(detail) });
    console.log(`note ${label}${detail ? `  (${detail})` : ""}`);
  };
  const save = (extra = {}) => {
    mkdirSync("local-snapshots/e2e-modes", { recursive: true });
    writeFileSync(join("local-snapshots/e2e-modes", `${name}.json`), JSON.stringify({ at: new Date().toISOString(), lines, ...extra }, null, 2));
  };
  return { check, note, save, failed: () => failed, lines };
}

export { execFileSync };
