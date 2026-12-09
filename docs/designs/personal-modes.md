# Personal build: PC modes

Algone is a personal tool. Nothing goes to a store, AMO or Mozilla signing.

Machine-specific paths (the mode file, profile folders, the nightly log) live only in a local file,
`%LOCALAPPDATA%\Algone\personal.json`, which is never committed:

```jsonc
{
  "mode_file": "<path to mode.json written by the PC's mode switch>",
  "profiles": { "draw": "<profile dir>", "money": "<profile dir>", "fun": "<profile dir>" },
  "firefox": "<path to Firefox Developer Edition firefox.exe>",
  "nightly_log": "<path to a CSV>",
  "cookie_profile": "<signed-in profile the nightly check copies cookies from>"
}
```

## Pieces and their contracts

1. **Rule sets** `packages/rules/modes.json`, policy in `packages/core/src/pcMode.ts`:
   `decideUrl(url, {mode, allow, block}, MODES)`, `applyPcMode(settings, runtime, pc, MODES, SITES)`,
   `parseHostReply(raw)`. Modes: `draw` (drawing references only), `money` (work; fun sites blocked;
   YouTube search/watch and Reddit threads only), `fun` (everything, feeds off).
2. **Native host** `algone_mode` (`apps/native-host/`): Firefox runs it over stdio (32-bit length + JSON).
   Request `{"t":"getMode"}`. Reply `{"mode","since","task"?,"allow"?,"block"?}` read from the mode file
   (env `ALGONE_MODE_FILE` overrides `mode_file`). Missing or bad file: `{"mode":"fun","since":"","error":"..."}`.
   Registered at `HKCU\Software\Mozilla\NativeMessagingHosts\algone_mode`; `allowed_extensions`:
   `["algone@joshwright22.github.io"]`.
3. **Personal build**: `node apps/extension/scripts/build.mjs --target firefox --personal --profile-mode <draw|money|fun> --out-dir <dir>`.
   Adds `nativeMessaging`, `webRequest`, `webRequestBlocking`, `webNavigation`, `tabs`, `<all_urls>`;
   turns off remote rules, self-update and the welcome tab. `PROFILE_MODE` is the fallback when the host
   does not answer. The background asks the host on startup and every 30 seconds, keeps `pc` (a `PcState`)
   in `storage.local`, blocks main-frame loads and in-page navigations the mode refuses by sending the tab
   to `blocked.html?url=...`, and in strict modes refuses loosening (snooze, break, showing a feed).
4. **Install**: `py -3.12 scripts/personal/install.py` builds one XPI per mode profile, unpacks it to
   `%LOCALAPPDATA%\Algone\addon\<mode>-<hash>\`, and writes a pointer file
   `<profile>\extensions\algone@joshwright22.github.io` holding that folder's path (a copied `.xpi`
   stays locked while the profile runs; the pointer can be swapped any time and loads at next start).
   It writes the needed prefs to `user.js`, registers the native host, and allows Algone in private
   windows through `distribution\policies.json` next to `firefox.exe`. Browser: Firefox Developer
   Edition, unpacked without admin under `%LOCALAPPDATA%` (it honors `xpinstall.signatures.required=false`;
   release Firefox does not). Details: [../personal-install.md](../personal-install.md).
5. **Mode switch**: a local script outside this repo writes the mode file, then launches Developer
   Edition with that mode's profile. Open Algone browsers follow within 30 seconds.
6. **Nightly**: `tests/nightly/` checks every site, repairs selectors with plain code, calls one agent
   only when that fails, re-tests, commits, pushes, reinstalls the XPIs, and appends one line to `nightly_log`.

## Privacy rule for this repo

The repo is public. Never commit cookies, tokens, profile files, logged-in page snapshots, account or
server names, message text, local paths with a user name, or anything from `personal.json`.
Logged-in results stay in `test-results/` or `local-snapshots/`, which are ignored.
