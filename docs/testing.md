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
| `node tests/e2e-modes/persite.mjs` | Josh's per-site test in Fun mode, logged out only (see below) | Windows |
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
  without their sign-ins (cookies, site storage, logins, session and history are never copied) or
  caches, so every copy runs logged out, then run `install.py` on the copies with a
  temp `personal.json` (`--config`), a temp mode file and a test host name, and delete the copies at
  the end. The real mode file and the real `algone_mode` host are only read. A test refuses a
  profile that Firefox holds open.
- **Never reuse sign-ins.** On 2026-12-08 test browsers ran on copies of signed-in profiles and Josh
  was logged out: sites revoke a session that shows up from a new device, and Google rotates its
  session cookies. Tests never copy cookies or site storage, and never start a signed-in profile.
  Signed-in checks are done by hand in the real profile.
- **Nothing private in output.** Tests print hosts, paths and pass/fail, never full addresses,
  titles, names or message text. JSON results go to `local-snapshots/` (git-ignored; Playwright empties `test-results/` on every run). Never commit a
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

Last run (2026-12-08, Developer Edition, both copies): 118 checks passed.

| Tab | Draw | Money | Fun |
|---|---|---|---|
| Twitch, Reddit front page | blocked | blocked | loads (draw profile: PAC network error) |
| Reddit thread, YouTube home, YouTube watch, GitHub repo | blocked | loads | loads |
| YouTube Short | blocked | blocked | loads as the watch page (Algone moves Shorts to /watch), which Money then allows |
| Discord web, drawing reference | loads | loads | loads |

Refused tabs reached the blocked page within 35 s of every switch. Restart, private window and
no-host fallback (draw blocks Twitch, fun allows it, whatever the file says) all passed.

## tests/e2e-modes/persite.mjs

Checks, per site, that feeds, recommendations, autoplay, Shorts/Reels, Explore/Trending and For You
are gone while search, direct links, subscriptions, messages, comments and the user's own page still
work, using the selectors in each rule file. It now runs logged out; items that need an account come
out inconclusive.

The one signed-in run (2026-12-08 21:45, before sign-ins were banned from tests):

| Site | Gone | Still works |
|---|---|---|
| YouTube | pass | search, direct link, comments pass; subscriptions, own channel not signed in |
| Reddit, Twitch, Discord | pass | pass |
| X | feed, recommendations, Explore pass; **For You fails** (the tab effect clicks back to For You) | search, direct link, messages, comments, own profile pass; **Following fails** (the timeline rule hides it too) |
| Instagram | autoplay, Reels, Explore pass; feed not signed in | direct link passes; rest not signed in |
| TikTok | pass | direct link, following link pass; rest not signed in |

The X rules are being repaired with the site rules (`packages/rules/sites/x.json`).

## tests/adversarial/

`attacks.mjs` runs on fresh temp profiles (not copies of the real ones, whose PAC filter would hide
what Algone alone lets through). `browser-ui.mjs` drives Firefox's own UI from its chrome context
and needs Firefox started with `-remote-allow-system-access`, which `launch(..., { systemAccess: true })` asks geckodriver (0.36 or newer) for with `--allow-system-access`.
`found.test.ts` pins each leak these runs found, as a unit test that failed before its fix; it runs
with `npx vitest run`.

### Last results (2026-12-08)

`attacks.mjs`: 122 attacks on Money and Draw, 121 blocked or working as intended, 1 accepted.
`browser-ui.mjs`: URL bar, view-source: (shows only the source of the blocked page: the request under it is refused), Reader View and a tab opened from browser UI blocked;
disabling Algone accepted; Picture-in-Picture inconclusive headless.

Blocked, nothing to fix: http, upper case, trailing dot, mobile hosts; Shorts, Trending, Explore,
Gaming, Mixes, YouTube Music home; Reddit front page, /best, /r/all, /r/popular, subreddit listings,
old., np., sh. hosts; GitHub Trending; Wayback snapshots; Translate proxies and translate.google.com;
listed Invidious, Redlib and Nitter instances; google.com/url, DuckDuckGo and Facebook redirectors;
server 302, meta refresh, script and form redirects; Twitch player and /r/all frames; window.open
and target=_blank; pushState, replaceState and router clicks on YouTube and Reddit; Back/Forward
around a blocked in-page move; Twitch as the startup home page; Reader View; tabs opened by browser
UI (bookmarks, history, top sites, URL-bar suggestions all open this way).

Fixed (each with a test in `found.test.ts` that failed first):

| Leak | Fix |
|---|---|
| An unlisted Invidious instance showed its popular feed in Money | `blockLabels` in `modes.json`: hosts named invidious, piped, redlib, libreddit, teddit, nitter, proxitok, poketube, rimgo, safetwitch, twineo (or those words plus a digit or "-") are blocked in Draw and Money, frames too |
| A feed site through a proxy (www-youtube-com.translate.goog/, a Wayback copy of youtube.com/) showed its feed in Money: Algone's hiding never runs on the proxy host | Strict modes refuse a Translate or Wayback page of a supported feed site and point to the site itself; proxies of other pages stay allowed |
| Discord Activities (games, Watch Together) load in discordsays.com frames | `discordsays.com` blocked in Draw and Money |
| Draw sent Google image search to the blocked page when Google showed its captcha (/sorry) | `/sorry/**` allowed on google.com in Draw |

Accepted, with reasons:

| Gap | Why it stays | What could close it (Josh decides) |
|---|---|---|
| archive.today snapshots (archive.ph) in Money | Frozen copies with no live feed; their short ids hide the original address. Draw blocks them | Add archive.ph/.is/.today to Money's block list (also blocks reading archived work pages) |
| Disabling Algone in about:addons | Any user can disable an add-on Firefox did not install by policy | `policies.json`: `ExtensionSettings` with `"installation_mode": "force_installed"` and a local `install_url` (needs one XPI for all profiles); `BlockAboutAddons`, `BlockAboutConfig`, `BlockAboutProfiles`, `DisableDeveloperTools` |
| Other browsers (release Firefox with the everyday profile, Edge, Chrome) | Outside Algone; release Firefox cannot run the unsigned build | The mode switch could close them or apply the same rules to them |
| Front ends under other names (inv.*, iv.*, new mirrors) in Money | Not on the list and not named by software; Draw blocks every unknown host | Add them as found |
| Picture-in-Picture after a block | Headless Firefox opened no PiP window, so not shown. Blocking replaces the page, which ends its video, and Firefox closes PiP when its video goes | A manual check: start PiP on a YouTube watch page in Money, switch to Draw |
| New-tab tiles and URL-bar suggestions show titles of refused sites | Display only; opening one is blocked like any address | None needed |
