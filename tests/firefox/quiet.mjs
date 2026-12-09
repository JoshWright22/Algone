// Every Firefox a test starts is muted and runs uBlock Origin (Josh 12/08, after hearing a Twitch
// ad from a test browser). uBlock comes from ALGONE_UBO_XPI, else "ubo_firefox_xpi" in
// %LOCALAPPDATA%\Algone\personal.json; it is copied to a temp folder first and never written.
// Without either (CI), the browser is still muted and only local or routed pages are expected.
import { copyFileSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const MUTE_PREFS = {
  "media.volume_scale": "0.0",
  "media.autoplay.default": 5,
  "media.autoplay.blocking_policy": 2,
  "media.autoplay.block-webaudio": true,
};

/** Adds the mute prefs to selenium Firefox options. */
export function muted(options) {
  for (const [k, v] of Object.entries(MUTE_PREFS)) options.setPreference(k, v);
  return options;
}

export function uboXpi() {
  if (process.env.ALGONE_UBO_XPI) return process.env.ALGONE_UBO_XPI;
  try {
    const cfg = JSON.parse(readFileSync(join(process.env.LOCALAPPDATA ?? "", "Algone", "personal.json"), "utf8"));
    if (cfg.ubo_firefox_xpi && existsSync(cfg.ubo_firefox_xpi)) return cfg.ubo_firefox_xpi;
  } catch {
    // None configured.
  }
  return null;
}

/** Installs uBlock Origin as a temporary add-on from a private copy. Returns false when none is set up. */
export async function addUbo(driver) {
  const src = uboXpi();
  if (!src) return false;
  const copy = join(mkdtempSync(join(tmpdir(), "algone-ubo-")), "uBlock0@raymondhill.net.xpi");
  copyFileSync(src, copy);
  await driver.installAddon(copy, true);
  return true;
}
