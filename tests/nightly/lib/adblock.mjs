// Every browser the nightly starts is muted and runs uBlock Origin next to Algone: that is how the
// sites are really browsed, and no check may ever play an ad out loud.
//   Firefox: uBlock Origin from the XPI at `ubo_firefox_xpi` in personal.json, copied (never
//            changed in place) to a cache and installed as a temporary add-on.
//   Chromium: uBlock Origin Lite, unpacked at `ubo_chromium_dir` (Chromium no longer loads
//            Manifest V2, so the full uBlock Origin cannot run there). Downloaded from its
//            GitHub release into the cache, and recorded in personal.json, if missing.
// A browser that would start without these is refused.
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localAppData, personalPath, readPersonal } from "./config.mjs";

export const MUTED_PREFS = {
  "media.volume_scale": "0.0",
  "media.autoplay.default": 5,
  "media.autoplay.blocking_policy": 2,
};
export const MUTED_ARGS = ["--mute-audio", "--autoplay-policy=user-gesture-required"];

const cacheDir = () => join(localAppData(), "Algone", "cache", "ublock");
const LITE_RELEASES = "https://api.github.com/repos/uBlockOrigin/uBOL-home/releases/latest";

function remember(key, value) {
  const p = personalPath();
  const cur = existsSync(p) ? readPersonal() : {};
  if (cur[key] === value) return;
  cur[key] = value;
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, `${JSON.stringify(cur, null, 2)}\n`);
}

/** A cached copy of the uBlock Origin XPI for Firefox. Throws if there is none. */
export function ublockXpi(personal = readPersonal()) {
  const src = process.env.UBLOCK_XPI ?? personal.ubo_firefox_xpi;
  const copy = join(cacheDir(), "uBlock0@raymondhill.net.xpi");
  if (src && existsSync(src)) {
    mkdirSync(cacheDir(), { recursive: true });
    // Only ever read from: the profile it lives in is never changed.
    if (!existsSync(copy) || statSync(src).mtimeMs > statSync(copy).mtimeMs) copyFileSync(src, copy);
  }
  if (!existsSync(copy)) throw new Error("no uBlock Origin for Firefox: set ubo_firefox_xpi in personal.json");
  return copy;
}

/** An unpacked uBlock Origin Lite for Chromium. Downloads it once if missing. */
export async function ublockChromiumDir(personal = readPersonal()) {
  const known = process.env.UBLOCK_CHROMIUM ?? personal.ubo_chromium_dir;
  if (known && existsSync(join(known, "manifest.json"))) return known;
  const dir = join(cacheDir(), "chromium-lite");
  if (!existsSync(join(dir, "manifest.json"))) {
    mkdirSync(cacheDir(), { recursive: true });
    const res = await fetch(LITE_RELEASES, { headers: { "user-agent": "algone-nightly", accept: "application/vnd.github+json" } });
    if (!res.ok) throw new Error(`uBlock Origin Lite release lookup failed: HTTP ${res.status}`);
    const asset = (await res.json()).assets.find((a) => a.name.endsWith(".chromium.zip"));
    if (!asset) throw new Error("no uBlock Origin Lite Chromium build in the latest release");
    const zip = join(cacheDir(), asset.name);
    writeFileSync(zip, Buffer.from(await (await fetch(asset.browser_download_url)).arrayBuffer()));
    const tmp = join(cacheDir(), "unpack");
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
    // Windows tar (bsdtar) reads zip files.
    if (process.platform === "win32") execFileSync(join(process.env.SystemRoot ?? "C:/Windows", "System32", "tar.exe"), ["-xf", zip, "-C", tmp]);
    else execFileSync("unzip", ["-q", zip, "-d", tmp]);
    const inner = existsSync(join(tmp, "manifest.json")) ? tmp : readdirSync(tmp).map((d) => join(tmp, d)).find((d) => existsSync(join(d, "manifest.json")));
    if (!inner) throw new Error("uBlock Origin Lite zip has no manifest");
    rmSync(dir, { recursive: true, force: true });
    cpSync(inner, dir, { recursive: true });
    rmSync(tmp, { recursive: true, force: true });
  }
  JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
  remember("ubo_chromium_dir", dir);
  return dir;
}

/**
 * Whether the black-box live checks start their browsers muted and with uBlock Origin, through
 * the shared launcher in tests/live/browsers.mjs. The nightly refuses to run them otherwise.
 */
export function liveChecksAreSafe(root = ".") {
  const launcher = join(root, "tests/live/browsers.mjs");
  if (!existsSync(launcher)) return { ok: false, why: "tests/live/browsers.mjs is missing" };
  const src = readFileSync(launcher, "utf8");
  if (!src.includes("--mute-audio") || !src.includes("media.volume_scale") || !/ublock/i.test(src)) return { ok: false, why: "the live-check launcher is not muted with uBlock Origin" };
  for (const f of ["tests/live/run.mjs", "tests/firefox/live.mjs"]) {
    if (!/browsers\.mjs/.test(readFileSync(join(root, f), "utf8"))) return { ok: false, why: `${f} does not use the shared launcher` };
  }
  return { ok: true };
}
