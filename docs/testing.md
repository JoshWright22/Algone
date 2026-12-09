# Testing

Which test proves what, and how to run it. Unit and Chromium tests run in CI. The real-browser
tests below need Windows, Firefox Developer Edition and, for the profile tests, the personal install
from [personal-install.md](personal-install.md).

| Command | What it proves | Where |
|---|---|---|
| `npx vitest run` | Rules, settings, PC mode policy (`decideUrl`, frames, wrappers), leaks found in the browser | CI |
| `npx tsc --noEmit -p tsconfig.json` | Types | CI |
| `npx playwright test --project=e2e` | Chromium: hiding, modes, barriers, PC mode with a test build | CI (build with `--test` first) |
| `node tests/firefox/smoke.mjs` | The Firefox build loads | CI |
| `node tests/firefox/pcmode.mjs` | Personal build + test native host: mode switch, Reddit front page, frames | Windows |
| `node tests/e2e-modes/switch.mjs` | The installed setup on copies of the real mode profiles | Windows, personal install |
| `node tests/e2e-modes/persite.mjs` | Josh's per-site test, Fun mode, signed in | Windows, signed-in fun profile |
| `node tests/adversarial/attacks.mjs` | URL, wrapper, front end, redirect, frame, window and in-page attacks on Money and Draw | Windows |
| `node tests/adversarial/browser-ui.mjs` | URL bar, browser-opened tabs, Picture-in-Picture, disabling Algone | Windows |

Before the Chromium tests: `node apps/extension/scripts/build.mjs --target chrome,firefox --test --out-dir apps/extension/dist-test`.

## Rules for every real-browser run

- **Muted, with an ad blocker.** Every browser a test starts is muted (`media.volume_scale` 0,
  `media.autoplay.default` 5, `media.autoplay.blocking_policy` 2; Chromium `--mute-audio
  --autoplay-policy=user-gesture-required`) and runs uBlock Origin. `tests/e2e-modes/lib.mjs`
  `launch()` does both: uBlock comes from the copied profile, or a read-only copy of the money
  profile's uBlock XPI is installed as a temporary add-on.
- **Never the real profiles.** The profile tests copy the closed mode profiles to a temp folder
  (leaving out caches and any one site's storage over 40 MB), run `install.py` on the copies with a
  temp `personal.json` (`--config`), a temp mode file and a test host name, and delete the copies at
  the end. The real mode file and the real `algone_mode` host are only read. A test refuses a
  profile that Firefox holds open.
- **Nothing private in output.** Tests print hosts, paths and pass/fail, never full addresses,
  titles, names or message text. JSON results go to `test-results/` (git-ignored). Never commit a
  screenshot or page snapshot from a signed-in profile.
- **Read only on the sites.** No posting, voting, following, liking, messaging or settings changes.
- Long runs go through the shared machine's queue: `firefighter run --minutes 30 --name "Algone <what>" -- node <test>`.

## tests/e2e-modes/switch.mjs

Per profile copy (draw and fun by default; `--profiles`): installs, starts Developer Edition
headless, opens nine tabs (Twitch, Reddit front page, a Reddit thread, YouTube home, a watch page, a
Short, Discord web, GitHub, a drawing reference site) and writes the temp mode file
draw → money → fun → money. After each switch every tab must show what the new mode allows:
refused tabs reach the blocked page on their own within 35 s; tabs the new mode allows again open
from the blocked page within 35 s. Then it checks that Algone survives a restart (active, enabled,
unsigned in `extensions.json`), that a private window is blocked the same way (Developer Edition's
`policies.json` allows Algone there), and that with the host unregistered each profile falls back
to its own mode whatever the mode file says.

The draw and money profiles also carry an older PAC proxy filter (`network.proxy.autoconfig_url`).
The test reads that PAC and expects a network error, not the site, where the PAC refuses a page that
Algone allows.

<!-- results-switch -->

## tests/e2e-modes/persite.mjs

<!-- results-persite -->

## tests/adversarial/

`attacks.mjs` runs on fresh temp profiles (not copies of the real ones, whose PAC filter would hide
what Algone alone lets through). `browser-ui.mjs` drives Firefox's own UI from its chrome context
and needs Firefox started with `-remote-allow-system-access`, which `launch(..., { systemAccess: true })` asks geckodriver (0.36 or newer) for with `--allow-system-access`.
`found.test.ts` pins each leak these runs found, as a unit test that failed before its fix; it runs
with `npx vitest run`.

<!-- results-attacks -->
