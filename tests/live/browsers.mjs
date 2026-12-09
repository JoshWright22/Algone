// The one way the live checks start a browser: always muted, always with uBlock Origin next
// to Algone (that is how the sites are really browsed, and no test may play an ad out loud).
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Builder } from "selenium-webdriver";
import firefox from "selenium-webdriver/firefox.js";

// Not under test-results/: Playwright empties that folder on every run.
const CACHE = resolve("node_modules/.cache/algone-ublock");
const RELEASES = "https://api.github.com/repos/gorhill/uBlock/releases/latest";
// Chromium no longer loads Manifest V2, so Chromium gets uBlock Origin Lite.
const LITE_RELEASES = "https://api.github.com/repos/uBlockOrigin/uBOL-home/releases/latest";

/** Firefox prefs that keep every test page silent. */
export const MUTED_PREFS = {
  "media.volume_scale": "0.0",
  "media.autoplay.default": 5,
  "media.autoplay.blocking_policy": 2,
};

/**
 * The published rules overlay would replace the rules under test, so its host never
 * resolves in a test browser. Live checks always test the rules in this checkout.
 */
export const RULES_HOST = "joshwright22.github.io";

/** Chromium switches that keep every test page silent. */
export const MUTED_ARGS = ["--mute-audio", "--autoplay-policy=user-gesture-required"];

async function download(suffix, releases = RELEASES) {
  mkdirSync(CACHE, { recursive: true });
  const known = readdirSync(CACHE).find((f) => f.endsWith(suffix));
  if (known) return join(CACHE, known);
  const res = await fetch(releases, { headers: { "user-agent": "algone-live-checks", accept: "application/vnd.github+json" } });
  if (!res.ok) throw new Error(`uBlock Origin release lookup failed: HTTP ${res.status}`);
  const asset = (await res.json()).assets.find((a) => a.name.endsWith(suffix));
  if (!asset) throw new Error(`no uBlock Origin asset ending in ${suffix}`);
  const file = join(CACHE, asset.name);
  writeFileSync(file, Buffer.from(await (await fetch(asset.browser_download_url)).arrayBuffer()));
  return file;
}

/** A copy of uBlock Origin for Firefox: the one in a mode profile if there is one, else the release. */
export async function ublockXpi() {
  const copy = join(CACHE, "firefox-ublock.xpi");
  if (existsSync(copy)) return copy;
  mkdirSync(CACHE, { recursive: true });
  const candidates = [process.env.UBLOCK_XPI];
  try {
    const personal = JSON.parse(readFileSync(join(process.env.LOCALAPPDATA ?? "", "Algone", "personal.json"), "utf8"));
    for (const dir of Object.values(personal.profiles ?? {})) {
      candidates.push(join(dir, "extensions", "uBlock0@raymondhill.net.xpi"));
    }
  } catch {
    // No personal build on this machine.
  }
  const local = candidates.find((p) => p && existsSync(p));
  // Only ever copied from, so the profile it lives in is never changed.
  copyFileSync(local ?? (await download(".firefox.signed.xpi")), copy);
  return copy;
}

/** An unpacked uBlock Origin Lite for Chromium (the release build). */
export async function ublockChromiumDir() {
  const dir = join(CACHE, "chromium-lite");
  if (existsSync(join(dir, "manifest.json"))) return dir;
  const zip = await download(".chromium.zip", LITE_RELEASES);
  const tmp = join(CACHE, "unpack");
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  // Windows tar (bsdtar) reads zip files; a GNU tar earlier on PATH does not.
  if (process.platform === "win32") execFileSync(join(process.env.SystemRoot ?? "C:/Windows", "System32", "tar.exe"), ["-xf", zip, "-C", tmp]);
  else execFileSync("unzip", ["-q", zip, "-d", tmp]);
  const inner = existsSync(join(tmp, "manifest.json"))
    ? tmp
    : readdirSync(tmp).map((d) => join(tmp, d)).find((d) => existsSync(join(d, "manifest.json")));
  rmSync(dir, { recursive: true, force: true });
  cpSync(inner, dir, { recursive: true });
  rmSync(tmp, { recursive: true, force: true });
  return dir;
}

/** Chromium launch switches: muted, Algone (when given) and uBlock Origin. */
export async function chromiumArgs(algoneDir) {
  const ubo = await ublockChromiumDir();
  const exts = [ubo, ...(algoneDir ? [algoneDir] : [])].join(",");
  return [
    ...MUTED_ARGS,
    `--host-resolver-rules=MAP ${RULES_HOST} 127.0.0.1`,
    `--disable-extensions-except=${exts}`,
    `--load-extension=${exts}`,
  ];
}

/**
 * Starts Firefox (FIREFOX_BIN, headless) muted, with uBlock Origin and, unless `plain`,
 * the Algone build. Closes the tabs the add-ons open, so the test tab is never throttled.
 */
export async function firefoxDriver({ profile, mobile = false, plain = false, algone = "apps/extension/dist-test/firefox", prefs = {} } = {}) {
  const options = new firefox.Options().addArguments("-headless").windowSize({ width: mobile ? 412 : 1366, height: 900 });
  if (process.env.FIREFOX_BIN) options.setBinary(process.env.FIREFOX_BIN);
  if (profile) options.addArguments("-profile", profile);
  for (const [k, v] of Object.entries({ ...prefs, ...MUTED_PREFS })) options.setPreference(k, v);
  // Resolves to this machine, so the published rules overlay cannot load (see RULES_HOST).
  options.setPreference("network.dns.localDomains", RULES_HOST);
  if (mobile) {
    options.setPreference("general.useragent.override", "Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0");
  }
  const builder = new Builder().forBrowser("firefox").setFirefoxOptions(options);
  if (process.env.GECKODRIVER) builder.setFirefoxService(new firefox.ServiceBuilder(process.env.GECKODRIVER));
  const driver = await builder.build();
  try {
    const main = await driver.getWindowHandle();
    await driver.installAddon(await ublockXpi(), true);
    if (!plain) await driver.installAddon(resolve(algone), true);
    // uBlock Origin compiles its filter lists on first start.
    await driver.sleep(5000);
    for (const handle of await driver.getAllWindowHandles()) {
      if (handle === main) continue;
      await driver.switchTo().window(handle);
      await driver.close();
    }
    await driver.switchTo().window(main);
  } catch (e) {
    await driver.quit();
    throw e;
  }
  return driver;
}
