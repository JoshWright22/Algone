# Rules

Each supported site has one JSON file at `packages/rules/sites/<site>.json`. Rules are data: selectors, paths, labels, and names from fixed lists. They hold no scripts, step lists, or regular expressions.

The validator in `packages/rules/src/schema.ts` runs in the build, in CI, and on every fetched file in the extension.

## Format

```jsonc
{
  "id": "youtube",
  "name": "YouTube",
  "hosts": ["www.youtube.com", "m.youtube.com"],
  "routes": { "home": ["/"], "watch": ["/watch"] },
  "elements": [
    { "id": "home", "label": "Home feed", "group": "Feeds",
      "class": "algorithmic", "feed": true,
      "selectors": ["ytd-browse[page-subtype=\"home\"]"], "routes": null }
  ],
  "protected": [
    { "path": "/results?search_query=test", "selector": "ytd-searchbox", "label": "Search" }
  ],
  "probes": [{ "path": "/", "live": true, "expect": ["home"] }],
  "walls": ["form[action*=\"consent\"]"],
  "verified": { "date": "2026-10-31", "method": "fixture", "notes": "" }
}
```

## Fields

"Published" means the field can change after a release through `rules.json` on the website. Everything else reaches users only in a store release.

| Field | Meaning | Published |
|---|---|---|
| `id`, `name` | Site ID and display name | No |
| `hosts` | Hosts in the manifest. A rule file cannot add one | No |
| `auxHosts` | Consent and redirect hosts that Algone Browser must allow | No |
| `routes` | Named paths on the site. A path, or `{ "path", "query", "unless" }`: `query` values must match, and no `unless` key may have a listed value (an empty list: the key may not be there). Instagram's home is `{ "path": "/", "unless": { "variant": ["following", "favorites"] } }`, so its Following feed is not the home feed | Only routes used just by hide elements. Routes used by effects, redirects, panels, or capture are not |
| `elements[].id`, `label`, `group` | The toggle shown to the user | Yes |
| `elements[].class` | `algorithmic` starts hidden. `extra` starts visible | Yes |
| `elements[].selectors` | What to hide. Each selector is its own array entry | Yes |
| `elements[].feed` | Marks the main feed, which the mode controls | No |
| `retired` | A list of element IDs. Turns off bundled elements with no replacement | Yes |
| `elements[].effect`, `effectSelector` | A behavior built into the extension: `stopAutoplay` (click the switch named by `effectSelector` off, again whenever the site turns it back on), `shortsToWatch`, `selectTab`, `loopMedia` (loop the videos `effectSelector` matches, so a clip feed never moves on), or `stayOnPage` (undo a move to another page of the site that no click, Enter or Back asked for, such as a Twitch raid or Kick host, and offer the link in a small notice) | No |
| `embeds` | `{ "hosts", "paths" }`: the site's player embedded in other pages (`youtube-nocookie.com/embed/*`). Algone runs in those frames on any page, only to hide the player's own suggestions | No |
| `slot` | Where a mode draws its content | Yes |
| `tuned` | Item, title, channel, and kind selectors for Tuned mode | Yes |
| `capture` | What the save button may read | No |
| `player` | Scopes the stop-at-end panel | No |
| `subscriptionsPath`, `searchUrl` | Links Algone offers | No |
| `protected` | UI that must stay visible. Tests fail if a rule hides it | No (tests only) |
| `probes` | Pages the live check opens, and which elements must exist | No (tests only) |
| `walls` | Selectors meaning a login, consent, or bot page was served | No (tests only) |
| `verified` | How the rule was last checked. See below | No |

A published selector is rejected if it contains `{`, `}`, `<`, `@`, `url(`, a backslash, `/*`, or a top-level comma. It is also rejected if its quotes or brackets are unbalanced, if it is over 500 characters, or if it is a bare broad selector such as `*`, `html`, `body`, `main`, `:root`, or `div`.

## Selector practice

- Prefer tag names, `href`, `aria-*`, and `:has()`.
- Avoid hashed class names and position.
- When a site changes, keep the old selector next to the new one for a while.
- A selector must never match search, subscription, or message UI.

## How to fix a site

1. Find out what changed. The site-check issue lists the failed probe. The workflow run's `site-snapshots` artifact holds `<site>-desktop.json`, a sanitized copy of the page structure.
2. Add the new selector to the element's `selectors` in `packages/rules/sites/<site>.json`.
3. Add or update a fixture (below).
4. Build and run the tests:

   ```sh
   node apps/extension/scripts/build.mjs --target chrome,firefox --test --out-dir apps/extension/dist-test
   npx vitest run
   npx playwright test --project=e2e
   ```

5. Check the real site, in Chromium and in Firefox:

   ```sh
   node tests/live/run.mjs --site <site>
   node tests/firefox/live.mjs --site <site>          # FIREFOX_BIN=<firefox.exe>
   node tests/firefox/live.mjs --signed-in --accept-signout --sites <site>   # may sign you out
   node tests/firefox/live.mjs --plain --site <site>  # without Algone: do the leak checks see anything?
   ```

   Each line says `pass`, `broken`, or `inconclusive`. Inconclusive means a login, bot, or error page was served, so it says nothing about your change. Results are also written as JSON under `test-results/`.

   Every test browser is muted and runs uBlock Origin (`tests/live/browsers.mjs`), and cannot reach the published rules file, so the checks test the rules in your checkout. `--signed-in` copies only the named sites' cookies and site storage from a signed-in Firefox profile (`--from <dir>`, or `cookie_profile` in `%LOCALAPPDATA%\Algone\personal.json`) into a throwaway profile, deletes it afterwards, and never prints or saves what it copied. Sites can end a session they see from a new browser, so a signed-in run may sign you out of your real browser; that is why it also needs `--accept-signout`.

   Besides the probes, each site can have leak checks in `tests/live/leaks/<site>.json`: pages a mode allows (a video, a post, search) with detectors for every way back to a feed (sidebars, end screens, autoplay, Shorts, trending links). A visible match fails the check and prints where it sits, so a repair knows what to hide. A leak page with `"frame": true` is opened inside an iframe on a neutral local page, the way other sites embed a YouTube player, and checked inside that frame. With `"action": "seekEnd"` the video plays to its end, and the check fails if the page then moved on by itself (autoplay, the next clip, a past broadcast's next video). `"pause"` plays a few seconds and pauses (the 2026 embedded player shows its "More videos" only once paused), and a list such as `["pause", "seekEnd"]` runs in order. Run a site once with `node tests/firefox/live.mjs --plain --site <id>` to see that each detector finds something without Algone; a detector that sees nothing proves nothing.
6. Update `verified` to match what you actually ran.
7. Open a PR. After it merges and CI passes, `pages.yml` publishes the rules.

Adding `claude-fix` to a `site-change` issue runs steps 1 to 4 and opens the PR for you. You still review and merge it.

**Publishing guard.** `pages.yml` compares the new file with the live one and probes only the sites that changed. A changed site that comes back `broken` keeps its previous entry, and the run shows a notice. Other sites publish normally. A rollback can take up to 24 hours to reach users.

After publishing an overlay, plan a store release: see `docs/release.md`.

## Fixtures

Fixtures are saved pages in `tests/fixtures/<site>/`, used by the browser tests. `tests/fixtures/<site>/cases.json` lists pages, the fixture each serves, and selectors that must be hidden or stay visible there; `tests/e2e/cases.spec.ts` runs them. There are three kinds of fixture.

| Kind | Where it comes from | What it proves |
|---|---|---|
| Reduced live copy | `tests/fixtures/save-live.mjs`, public pages with text and scripts removed | The selector matched the real page when it was saved |
| Hand-built | `tests/fixtures/make-handbuilt.mjs`, written from public selector sources, marked `<!-- hand-built -->` | Only that the machinery works, not that the selector matches the site |
| Logged-in snapshot | The weekly check in `docs/setup.md`, committed to `tests/fixtures/snapshots/<site>/` after `snapshot:scan` passes | The selector matched your logged-in page when it was saved |

To add a public page, add a line to `PAGES` in `save-live.mjs`, and run it. Never commit a logged-in page that has not passed the scan.

## What `verified.method` means

It records the best check this rule has actually had. Never raise it beyond what you ran. The website shows it to users.

| Value | Shown as | Meaning |
|---|---|---|
| `live-logged-in` | Real site, logged in | Passed the logged-in check on the real site |
| `live-logged-out` | Real site, logged out | Passed `tests/live` on the real site with no account |
| `fixture` | Saved test page only | Passed against a saved page only. Hand-built fixtures say nothing about the real site, so use the notes to say so |
| `unverified` | Not checked | Written but not checked, usually because a login or bot wall stopped the check |

`verified.date` is the date of that check. `verified.notes` holds anything a reader needs, such as which surfaces were not reached.
