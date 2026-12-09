# Nightly self-repair

Sites change their pages, and a changed page can stop a rule from matching. The nightly job
finds those breaks and repairs them, so Algone needs no hand maintenance. It runs on the
maintainer's PC, not in CI. It replaces the role of `site-check.yml` plus `claude-fix.yml` for
the personal build.

```sh
node tests/nightly/run.mjs              # the real run: pull, check, repair, test, commit, push, reinstall
node tests/nightly/run.mjs --dry-run    # check and try repairs, then undo them; no pull, commit or push
  --site <id>      one site only
  --no-push        commit but do not push
  --no-agent       never call the agent
  --no-firefox     skip the Firefox logged-out check
  --no-signed-in   skip the signed-in check
  --break <site>:<element>   with --dry-run: break that element's selectors first, to test the repair
```

Exit code 0 means every site passes or was repaired. 1 means something is still broken, the
run was refused (dirty tree, not on main, another run active), or a test failed.

## What one run does

1. **Update.** Refuses unless the checkout is on `main` with a clean tree, then
   `git pull --ff-only`, and `npm ci` if `package-lock.json` changed.
2. **Check.** Builds the test builds, then runs
   - `tests/live/run.mjs` (Chromium, logged out, desktop and mobile),
   - `tests/firefox/live.mjs` (Firefox, logged out),
   - a signed-in check in Firefox, **off by default**. It runs only for the sites named in
     `signed_in_sites` (an empty list by default), and only if `cookie_profile` is set too. Only those
     sites' own domains are copied: never their login or consent hosts, never google.com, and
     the domains of sites that revoke or rotate sessions seen from another browser (YouTube,
     X, Instagram, Facebook, Threads, TikTok, Twitch, Discord) only when that site is listed.
     Reusing a copy of a real session can sign you out of it on your own browser, so list a
     site only if that risk is acceptable. Cookies and storage are copied with SQLite's backup
     API into a temp profile, which is deleted after; the original is only opened read-only.

   A missing element counts as broken signed in only if a past run saw it signed in, since a
   site you are not signed in to says nothing.
3. **Baselines.** For every probe page that passed, a last-good record goes to
   `local-snapshots/nightly/<site>/` (ignored by git): a description of each expected element
   (tag, stable attributes, child tags, ancestors, position; no page text) and a sanitized
   snapshot from `tests/live/sanitize.mjs`. Signed-in records leave out ids, aria-labels and
   other values that could hold account data.
4. **Scripted repair**, for every element whose selectors match nothing (`tests/nightly/lib/`):
   - Find nodes on the live page most like the element's last-good record (or, without one, like
     its old selectors).
   - Generate candidates: the old selectors without ancestor parts, without hashed class names,
     with exact values loosened to stable prefixes; and for each similar node its custom tag,
     `data-testid`/`role`/`aria-label`/`page-subtype` attributes, stable classes, `href` prefix,
     `:has()` of known children, and an anchor on a stable ancestor.
   - Score them: must match the similar node, few matches, similar position, same attribute the
     old selector keyed on; rejected if it would contain any `protected` element on any protected
     page of the site, match the main content of the subscriptions or search page, cover most of
     the page, or fail the rule validator's text rules.
   - Add the best one next to the old selectors (old ones stay), rebuild, and re-run that site's
     checks. A site that still fails gets its file back.
5. **One agent**, only if something is still broken, `--no-agent` is not set, it is not a dry
   run, and the weekly usage pace (`pace_script --check`) says AHEAD or ON PACE with room for one
   agent (never at RESERVE, 85%+, or the 95% stop). One `claude -p` call covers every remaining
   failure, with a turn limit (40) and a time limit (30 minutes). It may edit only the broken
   sites' rule files and fixtures. Afterwards the nightly undoes any edit outside those files and
   any rule it weakened (a selector, element, protected entry, probe or wall removed, a probe
   narrowed, an element no longer hidden by default), then re-checks.
6. **Tests.** If anything changed: `vitest`, `tsc` and the Playwright e2e tests. Any failure
   undoes every repair.
7. **Commit and push.** The leak grep runs on the staged diff (user name, home path, emails,
   `cookie`, `token`, secret-looking strings, and `leak_patterns` from personal.json); any hit
   refuses the commit. The commit lists the repaired sites and is pushed to `main` (never
   forced). Then `scripts/personal/install.py --skip-unchanged` reinstalls the personal builds,
   if that script and flag exist.
8. **Log.** One line is appended to the CSV at `nightly_log`:
   `date,time,sites,passed,broken,repaired_script,repaired_agent,still_broken,commit,notes`.
   Lists are `;`-separated site ids. Notes are short and never hold paths, names or page text.

Browsers are headless and closed by the run; a check that hangs is killed with its own process
tree only.

## Silent, with an ad blocker, always

Every browser the nightly starts is muted (Firefox: `media.volume_scale` 0, autoplay blocked;
Chromium: `--mute-audio`, autoplay needs a gesture) and runs uBlock Origin next to Algone:

- Firefox gets uBlock Origin from the XPI at `ubo_firefox_xpi`, copied to
  `%LOCALAPPDATA%\Algone\cache\ublock` (the source profile is only read) and installed as a
  temporary add-on.
- Chromium gets uBlock Origin Lite, unpacked at `ubo_chromium_dir`; Chromium no longer loads
  Manifest V2, so the full uBlock Origin cannot run there. If the key is missing the nightly
  downloads the latest release from GitHub into the cache and records the path.

A browser that would start without these is refused. The black-box live checks run only when
`tests/live/run.mjs` and `tests/firefox/live.mjs` start their browsers through the shared muted
launcher `tests/live/browsers.mjs`; otherwise the nightly skips them and says so in the log.
Unit tests that load saved fixture pages use a muted Chromium with every network request
blocked instead, so nothing can load or play.

## Settings

All in `%LOCALAPPDATA%\Algone\personal.json`, which is never committed:

| Key | Meaning | Default |
|---|---|---|
| `repo` | The checkout the scheduled job runs in | the repo `register.ps1` runs from |
| `signed_in_sites` | Site ids to check signed in, e.g. `["hackernews"]` | `[]`: no signed-in check |
| `cookie_profile` | A signed-in Firefox profile to copy those sites' cookies from | none: no signed-in check |
| `firefox` | Firefox to use | Developer Edition under `%LOCALAPPDATA%` |
| `nightly_log` | The CSV log | `%LOCALAPPDATA%\Algone\nightly.csv` |
| `pace_script` | The weekly usage pace script | none: the agent never runs |
| `leak_patterns` | Extra strings the commit must not contain | none |
| `ubo_firefox_xpi` | uBlock Origin XPI for Firefox (only copied from) | none: Firefox is refused |
| `ubo_chromium_dir` | Unpacked uBlock Origin Lite for Chromium | downloaded to the cache |

Environment overrides: `ALGONE_NIGHTLY_LOG` (tests use it so they never write the real log),
`ALGONE_PERSONAL`, `FIREFOX_BIN`, `ALGONE_COOKIE_PROFILE`, `ALGONE_SIGNED_IN_SITES` (comma list), `ALGONE_NIGHTLY_MODEL`,
`ALGONE_NIGHTLY_WAIT` (ms to wait after each page load, default 5000), `UBLOCK_XPI`,
`UBLOCK_CHROMIUM`.

## Scheduling

```powershell
powershell -ExecutionPolicy Bypass -File scripts/nightly/register.ps1     # daily at 3:30 AM
powershell -ExecutionPolicy Bypass -File scripts/nightly/unregister.ps1
```

`register.ps1` clones the `repo` checkout if it is missing, writes a launcher to
`%LOCALAPPDATA%\Algone\nightly-task.cmd`, and registers the task "Algone nightly" for the
current user. The task runs `firefighter run --minutes 75 --name "Algone nightly" -- node
tests/nightly/run.mjs` in that checkout, after a `git pull`. Output goes to
`%LOCALAPPDATA%\Algone\nightly-last.log`. A full run with nothing to repair took 32 minutes on the
maintainer's PC (19 sites, three browser passes), so the lease is 75 minutes.

It runs only while you are logged on: running while logged off would need your Windows password
stored in the task. Wake-to-run is off; a PC that slept through 3:30 runs it when it wakes.

## Tests

```sh
npx vitest run tests/nightly       # generator, scorer, parsers, gates; fixture pages in headless Chromium
ALGONE_NIGHTLY_LOG=<temp csv> node tests/nightly/run.mjs --dry-run --no-agent
ALGONE_NIGHTLY_LOG=<temp csv> node tests/nightly/run.mjs --dry-run --no-agent --site youtube --break youtube:home
```

The last one breaks YouTube's home selector in the working copy, proves the scripted repair
finds a working replacement on the real site, and puts the file back.
