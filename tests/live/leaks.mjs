// Routes back to a feed from pages a mode allows, one file per site in tests/live/leaks/.
//
// {
//   "signedIn": ["selector only a signed-in page has"],   a signed-in run without it is inconclusive
//   "pages": [{
//     "path": "/watch?v=...", "host": "m.youtube.com" (default: the site's first host),
//     "viewport": "desktop" | "mobile", "signedIn": true (only checked signed in),
//     "scroll": true (scroll down and back first, so lazy sections load),
//     "action": "seekEnd" (play the video's last seconds, so end screens and autoplay show),
//               "pause" (play a few seconds, then pause, so a paused player's suggestions show),
//               or a list run in order, such as ["pause", "seekEnd"],
//     "frame": true (open the page inside an iframe on a neutral local page, as an embedded
//                    player is seen on other sites, and check inside that frame),
//     "hidden": [{ "label": "...", "selector": "...", "max": 0 }],   must not be visible (over max)
//     "keep":   [{ "label": "...", "selector": "..." }]               must stay visible
//   }]
// }
//
// The selectors here are detectors, written independently of the rule selectors (by link
// target, tag, or aria), so a site change that slips past a rule still shows up as a leak.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "leaks");

export const LEAKS = {};
export const SIGNED_IN = {};
for (const f of readdirSync(DIR).filter((f) => f.endsWith(".json"))) {
  const id = f.slice(0, -5);
  const data = JSON.parse(readFileSync(join(DIR, f), "utf8"));
  LEAKS[id] = data.pages ?? [];
  if (data.signedIn?.length) SIGNED_IN[id] = data.signedIn;
}
