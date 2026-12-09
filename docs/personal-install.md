# Personal install (Firefox Developer Edition, Windows)

This installs the personal build of Algone into one Firefox Developer Edition profile per PC mode
(draw, money, fun) and registers the `algone_mode` native messaging host, which tells Algone the
current mode. Nothing goes to a store or to Mozilla signing. The contracts are in
[designs/personal-modes.md](designs/personal-modes.md).

## Needs

- Windows, Python 3.12 (`py -3.12`), Node 22 or newer, and `npm ci` run once in this repo.
- Firefox Developer Edition. It can be unpacked without admin rights under `%LOCALAPPDATA%`.
  Release Firefox ignores `xpinstall.signatures.required`, so it cannot run an unsigned build.

## Install or update

```powershell
py -3.12 scripts/personal/install.py              # all modes
py -3.12 scripts/personal/install.py --dry-run    # print what would change, change nothing
py -3.12 scripts/personal/install.py --profiles draw,money
py -3.12 scripts/personal/install.py --skip-build # reuse the XPIs from the last build
```

The first run creates `%LOCALAPPDATA%\Algone\personal.json` with defaults. Fill in `mode_file`, the
JSON file your mode switch writes, and check the profile folders. That file stays on this PC and is
never committed. Later runs only add keys that are missing; they never change your values.

Each run is safe to repeat; when nothing is new it changes nothing. A run:

1. Builds one XPI per mode
   (`build.mjs --target firefox --personal --profile-mode <mode>`) into `%LOCALAPPDATA%\Algone\xpi\`.
2. Unpacks each XPI to `%LOCALAPPDATA%\Algone\addon\<mode>-<hash>\` and writes a pointer file,
   `<profile>\extensions\algone@joshwright22.github.io`, that holds that folder's path. Firefox
   reads the pointer once at startup and never keeps it open. A copied `.xpi` would stay locked
   while that profile runs and could not be replaced. With the pointer, an update works while
   Firefox is open and loads at the next start. Unused build folders are deleted, except while
   that mode's profile is running.
3. Writes a managed block at the end of each profile's `user.js`, between `// algone-begin` and
   `// algone-end`. The rest of the file is kept as it is:
   - `xpinstall.signatures.required = false`: Developer Edition then loads the unsigned build.
   - `extensions.autoDisableScopes = 0`: add-ons placed in the profile start enabled, with no prompt.
   - `extensions.startupScanScopes = 1`: scan the profile's add-ons at startup. Pointer changes were
     picked up with 0 as well; it stays set to be safe.
4. Creates the fun profile if its folder is missing. Its sign-ins come from `cookie_profile`
   (cookies through SQLite's backup API, plus site storage) and so do its add-ons (the `.xpi` files,
   without language packs). It then appears in `profiles.ini` as "Fun". Passwords are not copied.
   The signed-in profile is only read, never written. To make the fun profile again, close
   Firefox, delete the folder and run the installer.
5. Copies the host to `%LOCALAPPDATA%\Algone\host\` and registers it at
   `HKCU\Software\Mozilla\NativeMessagingHosts\algone_mode`, so the host keeps working if this repo
   moves.

Exit codes: 0 means done, 3 means a profile was running and still held an old `.xpi` copy from an
earlier install (close it and run again), and anything else is an error, with the message printed.

## Check

```powershell
py -3.12 scripts/personal/check_profile.py --profile <profile folder>
```

This starts Developer Edition headless on that profile, without automation, closes it again (only
the process it started), and reports Algone's entry from `extensions.json`. It exits 0 when Algone
is active and not disabled. Run it only on a profile that is closed. It refuses one that is open.

The host can be tested by itself:

```powershell
py -3.12 -m unittest discover -s apps/native-host/tests
py -3.12 -m unittest discover -s scripts/personal/tests
```

## How the host runs

Firefox starts `algone_mode.bat`, which runs `algone_host.py` with the Python that ran the installer
(`py -3.12` if that Python is gone). Firefox starts native hosts with `CREATE_NO_WINDOW`, including
`.bat` files, which it runs through `cmd.exe /s/c`, so no console window appears. One round trip
(start the host, ask `getMode`, get the answer) measured 65-150 ms through Developer Edition 163.
A compiled launcher saved about 20 ms per call but cost about 870 ms on its first start, so the plain
`.bat` stays. If `cmd.exe` has an AutoRun command set in the registry, it runs first and must not
print anything; the installer warns when one is set.

Requests are `{"t":"getMode"}`, answered with `{"mode","since","task"?,"allow"?,"block"?}`, and
`{"t":"ping"}`. Anything else gets `{"error"}`. A missing or bad mode file answers
`{"mode":"fun","since":"","error":"..."}`. The mode file is `ALGONE_MODE_FILE` if that is set,
otherwise `mode_file` in `personal.json`.

## Uninstall

```powershell
py -3.12 scripts/personal/install.py --uninstall                  # every mode, and the host
py -3.12 scripts/personal/install.py --uninstall --profiles fun   # one profile; the host stays
```

This removes the pointer file (and any old `.xpi` copy) and the unpacked builds. When all modes are
uninstalled, it also removes the host files and the host's registry key. Firefox keeps `user.js` values in `prefs.js` after
the line is gone, so the managed block is replaced by one that puts Firefox's defaults back
(signatures required, add-ons in the profile disabled until approved). Prefs that the rest of
`user.js` sets itself are left alone, and the block can be deleted after one start.
`personal.json`, the built XPIs and the fun profile itself stay.

If the `// algone-begin` / `// algone-end` lines in a `user.js` were edited so that they no longer
pair up, the installer stops and names the file rather than guess which lines are its own.
Paths written into the `.bat` and pointer files must be plain ASCII. The installer uses the
8.3 short name when a path is not ASCII, and stops if there is none.

## Notes

- Opening a profile in Developer Edition 163 upgrades it. Firefox's downgrade protection then
  stops an older release Firefox from opening that profile, so start mode profiles only with
  Developer Edition.
- Unpacked add-ons show `signedState: -1` in `extensions.json`. That is expected: signing is off.
