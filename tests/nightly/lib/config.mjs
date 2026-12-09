// Machine settings for the nightly. Paths come from %LOCALAPPDATA%\Algone\personal.json (never
// committed) or environment variables; this file holds no machine-specific values.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const localAppData = () => process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");
export const personalPath = () => process.env.ALGONE_PERSONAL ?? join(localAppData(), "Algone", "personal.json");

export function readPersonal() {
  const p = personalPath();
  if (!existsSync(p)) return {};
  try {
    return JSON.parse(readFileSync(p, "utf8").replace(/^﻿/, ""));
  } catch {
    return {};
  }
}

/** Everything the nightly needs to know about this machine. */
export function nightlyConfig(personal = readPersonal()) {
  const devEdition = join(localAppData(), "Firefox Developer Edition", "firefox.exe");
  const firefox = process.env.FIREFOX_BIN ?? personal.firefox ?? (existsSync(devEdition) ? devEdition : null);
  // Signed-in checks are off unless `signed_in_sites` names sites. Reusing a copy of real session
  // cookies in another browser can get those sessions revoked (Google rotates them; X,
  // Instagram, TikTok, Twitch and Discord sign out sessions seen from a new device).
  const listed = process.env.ALGONE_SIGNED_IN_SITES?.split(",") ?? personal.signed_in_sites ?? [];
  const signedInSites = Array.isArray(listed) ? listed.map((s) => String(s).trim()).filter(Boolean) : [];
  let cookieProfile = process.env.ALGONE_COOKIE_PROFILE ?? personal.cookie_profile ?? null;
  if (!signedInSites.length || (cookieProfile && !existsSync(cookieProfile))) cookieProfile = null;
  return {
    firefox,
    cookieProfile,
    signedInSites: cookieProfile ? signedInSites : [],
    log: process.env.ALGONE_NIGHTLY_LOG ?? personal.nightly_log ?? join(localAppData(), "Algone", "nightly.csv"),
    repo: personal.repo ?? null,
    model: process.env.ALGONE_NIGHTLY_MODEL ?? "claude-opus-5-5",
    pace: process.env.ALGONE_PACE_SCRIPT ?? personal.pace_script ?? null,
  };
}
