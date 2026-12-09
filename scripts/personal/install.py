"""Installs the personal Algone build into Firefox Developer Edition mode profiles (Windows).

    py -3.12 scripts/personal/install.py [--profiles draw,money,fun] [--dry-run] [--skip-build]
    py -3.12 scripts/personal/install.py --uninstall [--profiles ...]

What it does, every run (it is safe to run again; nothing changes when nothing is new):
  1. Reads %LOCALAPPDATA%\\Algone\\personal.json, adding any missing keys with defaults.
  2. Builds one XPI per mode with the extension build script and keeps it in <state>\\xpi\\.
  3. Unpacks each XPI to <state>\\addon\\<mode>-<hash>\\ and points the profile at it with a pointer
     file, <profile>\\extensions\\algone@joshwright22.github.io (this works while Firefox runs).
  4. Writes a managed block into each profile's user.js (between `// algone-begin` and
     `// algone-end`; the rest of the file is kept) so the unsigned add-on loads and stays enabled.
  5. Creates the fun profile when its folder is missing, seeded with the signed-in profile's
     sign-ins (cookies and site storage) and add-ons, and lists it in profiles.ini as "Fun".
  6. Copies the native host to <state>\\host\\ and registers it for Firefox under HKCU.

Machine paths live only in personal.json (never committed). See docs/personal-install.md.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import zipfile
from dataclasses import dataclass, field
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
ADDON_ID = "algone@joshwright22.github.io"
HOST_NAME = "algone_mode"
MODES = ("draw", "money", "fun")
BEGIN = "// algone-begin"
END = "// algone-end"
REG_BASE = r"Software\Mozilla\NativeMessagingHosts"

# Prefs that make an unsigned XPI in <profile>\extensions load, stay enabled and get re-read
# when the file changes. Verified on Firefox Developer Edition (see docs/personal-install.md).
USER_PREFS: dict[str, object] = {
    # Developer Edition honors this; release Firefox ignores it.
    "xpinstall.signatures.required": False,
    # Add-ons dropped into any scope start enabled, with no "new add-on" prompt.
    "extensions.autoDisableScopes": 0,
    # Scan the profile scope (1) at startup, so a replaced XPI is picked up after a restart.
    "extensions.startupScanScopes": 1,
}


# ---------------------------------------------------------------- config


def env_path(name: str) -> Path:
    value = os.environ.get(name)
    if not value:
        raise SystemExit(f"environment variable {name} is not set")
    return Path(value)


def state_dir() -> Path:
    return env_path("LOCALAPPDATA") / "Algone"


def find_signed_in_profile(appdata: Path) -> str:
    """The profile Firefox release starts with: [Install*] Default=, else *.default-release."""
    ini = appdata / "Mozilla" / "Firefox" / "profiles.ini"
    root = ini.parent
    try:
        sections = parse_ini(ini.read_text(encoding="utf-8"))
    except OSError:
        return ""
    def full(path: str, relative: bool) -> str:
        return str((root / path).resolve()) if relative else path

    installs = [k["Default"] for n, k in sections if n.startswith("Install") and k.get("Default")]
    # Developer Edition adds its own [Install*] section; the signed-in one is release's.
    for d in installs:
        if d.endswith(".default-release"):
            return full(d, not os.path.isabs(d))
    for name, keys in sections:
        path = keys.get("Path", "")
        if name.startswith("Profile") and path.endswith(".default-release"):
            return full(path, keys.get("IsRelative") == "1")
    return full(installs[0], not os.path.isabs(installs[0])) if installs else ""


def default_config() -> dict:
    home = env_path("USERPROFILE")
    modes = home / "Modes"
    return {
        "mode_file": "",
        "profiles": {m: str(modes / f"{m}-profile") for m in MODES},
        "firefox": str(env_path("LOCALAPPDATA") / "Firefox Developer Edition" / "firefox.exe"),
        "nightly_log": "",
        "cookie_profile": find_signed_in_profile(env_path("APPDATA")),
    }


def load_config(path: Path, dry_run: bool, log) -> dict:
    """Reads personal.json and fills in missing keys (existing values are never changed)."""
    current: dict = {}
    if path.exists():
        try:
            current = json.loads(path.read_text(encoding="utf-8-sig"))
        except ValueError as e:
            raise SystemExit(f"{path} is not valid JSON: {e}")
        if not isinstance(current, dict):
            raise SystemExit(f"{path} must hold a JSON object")
    merged = merge_defaults(current, default_config())
    if merged != current:
        if dry_run:
            log(f"would write {path} (adds missing keys)")
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            write_atomic(path, json.dumps(merged, indent=2) + "\n")
            log(f"wrote {path}")
    return merged


def merge_defaults(current: dict, defaults: dict) -> dict:
    out = dict(current)
    for key, value in defaults.items():
        if key not in out:
            out[key] = value
        elif isinstance(value, dict) and isinstance(out[key], dict):
            out[key] = merge_defaults(out[key], value)
    return out


# ---------------------------------------------------------------- small file helpers


def write_atomic(path: Path, text: str) -> None:
    tmp = path.with_name(path.name + ".algone-tmp")
    tmp.write_text(text, encoding="utf-8", newline="")
    os.replace(tmp, path)


def read_keep_newlines(path: Path) -> str:
    with open(path, encoding="utf-8", newline="") as f:
        return f.read()


def ascii_path(p: Path | str) -> str:
    """cmd.exe reads .bat files and Firefox reads pointer files in a legacy code page, so the paths
    written there must be ASCII. Falls back to the 8.3 short name, else stops with an error."""
    text = str(p)
    if text.isascii():
        return text
    if sys.platform == "win32":
        import ctypes

        buf = ctypes.create_unicode_buffer(1024)
        if ctypes.windll.kernel32.GetShortPathNameW(text, buf, 1024) and buf.value.isascii():
            return buf.value
    raise SystemExit(f"this path must be plain ASCII (rename the folder or enable 8.3 names): {text}")


def same_file(a: Path, b: Path) -> bool:
    try:
        return a.stat().st_size == b.stat().st_size and a.read_bytes() == b.read_bytes()
    except OSError:
        return False


def profile_in_use(profile: Path) -> bool:
    """Firefox holds parent.lock open without sharing while the profile is running."""
    lock = profile / "parent.lock"
    if not lock.exists():
        return False
    try:
        with open(lock, "r+b"):
            return False
    except OSError:
        return True


# ---------------------------------------------------------------- user.js


def pref_line(name: str, value: object) -> str:
    return f'user_pref("{name}", {json.dumps(value)});'


# Firefox keeps user.js values in prefs.js after the line is gone, so uninstalling writes these
# defaults back (only for prefs the rest of user.js does not set itself).
RESET_PREFS: dict[str, object] = {
    "xpinstall.signatures.required": True,
    "extensions.autoDisableScopes": 15,
    "extensions.startupScanScopes": 0,
}
INSTALL_NOTE = "// Written by Algone scripts/personal/install.py. Edits inside this block are replaced."
RESET_NOTE = "// Algone was uninstalled: these put Firefox's defaults back. Safe to delete after one start."


class UserJsError(ValueError):
    pass


def managed_block(prefs: dict[str, object], note: str = INSTALL_NOTE) -> str:
    return "\n".join([BEGIN, note, *(pref_line(k, v) for k, v in prefs.items()), END])


def user_js_remove(text: str) -> str:
    """Drops the managed block. Markers count only as whole lines; unpaired markers raise
    UserJsError instead of guessing which lines are ours."""
    out: list[str] = []
    inside = False
    for line in text.splitlines(keepends=True):
        s = line.strip()
        if s == BEGIN:
            if inside:
                raise UserJsError(f"two '{BEGIN}' lines without '{END}' between them")
            inside = True
        elif s == END:
            if not inside:
                raise UserJsError(f"'{END}' without '{BEGIN}' before it")
            inside = False
        elif not inside:
            out.append(line)
    if inside:
        raise UserJsError(f"'{BEGIN}' without '{END}' after it")
    return "".join(out)


def _with_block(rest: str, block: str) -> str:
    if rest and not rest.endswith("\n"):
        rest += "\n"
    return rest + block + "\n"


def user_js_apply(text: str, prefs: dict[str, object]) -> str:
    """Puts the managed block at the end of user.js, replacing an old one and keeping the rest."""
    return _with_block(user_js_remove(text), managed_block(prefs))


def user_js_reset(text: str) -> str:
    """Replaces the managed block with Firefox's defaults for the prefs it had loosened."""
    rest = user_js_remove(text)
    prefs = {k: v for k, v in RESET_PREFS.items() if not re.search(r'user_pref\(\s*"' + re.escape(k) + '"', rest)}
    return _with_block(rest, managed_block(prefs, RESET_NOTE)) if prefs else rest


# ---------------------------------------------------------------- profiles.ini


def parse_ini(text: str) -> list[tuple[str, dict[str, str]]]:
    sections: list[tuple[str, dict[str, str]]] = []
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith("[") and line.endswith("]"):
            sections.append((line[1:-1], {}))
        elif "=" in line and sections:
            k, v = line.split("=", 1)
            sections[-1][1][k.strip()] = v.strip()
    return sections


def profiles_ini_add(text: str, name: str, path: str) -> str | None:
    """Returns profiles.ini with a [ProfileN] for `path` appended, or None if one is already there.
    Nothing else in the file changes (Default= and the [Install*] sections stay as they were)."""
    sections = parse_ini(text)
    norm = os.path.normcase(os.path.normpath(path))
    numbers = []
    for sec, keys in sections:
        m = re.fullmatch(r"Profile(\d+)", sec)
        if not m:
            continue
        numbers.append(int(m.group(1)))
        p = keys.get("Path", "")
        if keys.get("IsRelative") != "1" and os.path.normcase(os.path.normpath(p)) == norm:
            return None
    n = max(numbers, default=-1) + 1
    nl = "\r\n" if "\r\n" in text else "\n"
    body = text.rstrip("\r\n")
    section = nl.join([f"[Profile{n}]", f"Name={name}", "IsRelative=0", f"Path={path}"])
    return (body + nl + nl if body else "") + section + nl


# ---------------------------------------------------------------- build


@dataclass
class BuildResult:
    xpis: dict[str, Path] = field(default_factory=dict)
    personal: bool = False


def build_flags_supported() -> tuple[bool, bool]:
    src = (REPO / "apps" / "extension" / "scripts" / "build.mjs").read_text(encoding="utf-8")
    def has(flag: str) -> bool:
        return re.search(r"[\"']?" + re.escape(flag) + r"[\"']?\s*:\s*\{\s*type", src) is not None

    return has("personal") and has("profile-mode"), has("native-host-name")


def zip_extension(folder: Path, out: Path) -> None:
    """Zips a built extension with manifest.json at the root (forward slashes, sorted, stable times)."""
    if not (folder / "manifest.json").is_file():
        raise SystemExit(f"no manifest.json in {folder}")
    tmp = out.with_name(out.name + ".algone-tmp")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(p for p in folder.rglob("*") if p.is_file()):
            info = zipfile.ZipInfo(f.relative_to(folder).as_posix(), date_time=(2020, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, f.read_bytes())
    os.replace(tmp, out)


def build_xpis(modes: list[str], out_dir: Path, host_name: str, log, dry_run: bool) -> BuildResult:
    personal, host_flag = build_flags_supported()
    result = BuildResult(personal=personal)
    if not personal:
        log("NOTE: build.mjs has no --personal/--profile-mode yet; building the plain Firefox XPI for every mode")
    if dry_run:
        for m in modes:
            result.xpis[m] = out_dir / f"algone-{m}.xpi"
            log(f"would build {result.xpis[m]}")
        return result
    out_dir.mkdir(parents=True, exist_ok=True)
    node = shutil.which("node")
    if not node:
        raise SystemExit("node is not on PATH")
    plain: Path | None = None
    for m in modes:
        xpi = out_dir / f"algone-{m}.xpi"
        if not personal and plain is not None:
            shutil.copyfile(plain, xpi)
            result.xpis[m] = xpi
            continue
        with tempfile.TemporaryDirectory(prefix="algone-build-") as tmp:
            cmd = [node, str(REPO / "apps/extension/scripts/build.mjs"), "--target", "firefox", "--out-dir", tmp]
            if personal:
                cmd += ["--personal", "--profile-mode", m]
                if host_flag:
                    cmd += ["--native-host-name", host_name]
            p = subprocess.run(cmd, cwd=REPO, capture_output=True, text=True)
            if p.returncode != 0:
                raise SystemExit(f"build failed for {m}:\n{p.stdout}\n{p.stderr}")
            zip_extension(Path(tmp) / "firefox", xpi)
        log(f"built {xpi.name}")
        result.xpis[m] = xpi
        plain = xpi
    return result


# ---------------------------------------------------------------- native host


def host_bat(python: str, script: Path) -> str:
    # Firefox runs .bat hosts through `cmd.exe /s/c` with CREATE_NO_WINDOW, so no console shows.
    # The absolute Python path saves the py.exe hop; py -3.12 is the fallback if Python moved.
    return "\r\n".join([
        "@echo off",
        f'if exist "{python}" (',
        f'  "{python}" -I "{script}" %*',
        ") else (",
        f'  py -3.12 -I "{script}" %*',
        ")",
        "",
    ])


def host_manifest(host_name: str, bat: Path) -> dict:
    return {
        "name": host_name,
        "description": "Algone PC mode (reads the mode file)",
        "path": str(bat),  # read by Firefox as JSON (UTF-8), so any path works here
        "type": "stdio",
        "allowed_extensions": [ADDON_ID],
    }


def install_host(host_dir: Path, host_name: str, log, dry_run: bool) -> None:
    src = REPO / "apps" / "native-host" / "algone_host.py"
    script = host_dir / "algone_host.py"
    bat = host_dir / f"{host_name}.bat"
    manifest = host_dir / f"{host_name}.json"
    if dry_run:
        log(f"would copy the native host to {host_dir} and register HKCU\\{REG_BASE}\\{host_name}")
        return
    # The folder must exist before ascii_path: an 8.3 short name exists only for an existing path.
    host_dir.mkdir(parents=True, exist_ok=True)
    files = {
        bat: host_bat(ascii_path(sys.executable), Path(ascii_path(host_dir)) / script.name),
        manifest: json.dumps(host_manifest(host_name, bat), indent=2) + "\n",
    }
    if not same_file(src, script):
        shutil.copyfile(src, script)
        log(f"copied {script.name}")
    for path, text in files.items():
        if not path.exists() or path.read_bytes() != text.encode("utf-8"):
            write_atomic(path, text)
            log(f"wrote {path.name}")
    import winreg

    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, rf"{REG_BASE}\{host_name}") as key:
        try:
            current, _ = winreg.QueryValueEx(key, "")
        except OSError:
            current = None
        if current != str(manifest):
            winreg.SetValueEx(key, "", 0, winreg.REG_SZ, str(manifest))
            log(f"registered HKCU\\{REG_BASE}\\{host_name}")
    warn_cmd_autorun(log)


def warn_cmd_autorun(log) -> None:
    """A cmd.exe AutoRun command runs before the .bat and could write into the message pipe."""
    import winreg

    for hive, name in ((winreg.HKEY_CURRENT_USER, "HKCU"), (winreg.HKEY_LOCAL_MACHINE, "HKLM")):
        try:
            with winreg.OpenKey(hive, r"Software\Microsoft\Command Processor") as k:
                value, _ = winreg.QueryValueEx(k, "AutoRun")
        except OSError:
            continue
        if value:
            log(f"WARNING: {name} cmd.exe AutoRun is set; if it prints anything the native host breaks")


def uninstall_host(host_dir: Path, host_name: str, log, dry_run: bool) -> None:
    import winreg

    if dry_run:
        log(f"would remove HKCU\\{REG_BASE}\\{host_name} and {host_dir}")
        return
    try:
        winreg.DeleteKey(winreg.HKEY_CURRENT_USER, rf"{REG_BASE}\{host_name}")
        log(f"removed HKCU\\{REG_BASE}\\{host_name}")
    except FileNotFoundError:
        pass
    for name in ("algone_host.py", f"{host_name}.bat", f"{host_name}.json"):
        (host_dir / name).unlink(missing_ok=True)
    try:
        host_dir.rmdir()
    except OSError:
        pass


# ---------------------------------------------------------------- profiles


def addon_dir_for(xpi: Path, mode: str, addon_root: Path) -> Path:
    digest = hashlib.sha256(xpi.read_bytes()).hexdigest()[:12]
    return addon_root / f"{mode}-{digest}"


def unpack_addon(xpi: Path, target: Path) -> None:
    """Extracts an XPI into `target` (all or nothing). An existing target is left as it is: its name
    is the build's hash, so it already holds this build."""
    if target.is_dir():
        return
    tmp = target.with_name(target.name + ".algone-tmp")
    if tmp.exists():
        shutil.rmtree(tmp)
    with zipfile.ZipFile(xpi) as z:
        for name in z.namelist():
            if name.startswith(("/", "\\")) or ".." in Path(name).parts:
                raise SystemExit(f"unsafe path in {xpi.name}: {name}")
        z.extractall(tmp)
    if not (tmp / "manifest.json").is_file():
        shutil.rmtree(tmp)
        raise SystemExit(f"{xpi.name} has no manifest.json at its root")
    os.replace(tmp, target)


def read_pointer(profile: Path) -> Path | None:
    try:
        line = (profile / "extensions" / ADDON_ID).read_text(encoding="utf-8").strip()
    except OSError:
        return None
    return Path(line) if line else None


def install_into_profile(profile: Path, addon: Path, log, dry_run: bool) -> str:
    """Points the profile at the unpacked build and writes the user.js block.

    Firefox reads a file named after the add-on ID in <profile>/extensions as a pointer to the
    add-on's folder. It reads the pointer once at startup and never keeps it open, so this works
    while the profile is running; Firefox loads the new folder at its next start. (A copied .xpi
    stays locked while Firefox runs and cannot be replaced then.)

    Returns "updated", "unchanged" or "pending" (an old .xpi copy is locked by a running Firefox)."""
    ext = profile / "extensions"
    pointer = ext / ADDON_ID
    legacy = ext / f"{ADDON_ID}.xpi"
    user_js = profile / "user.js"
    old = read_keep_newlines(user_js) if user_js.exists() else ""
    try:
        new = user_js_apply(old, USER_PREFS)
    except UserJsError as e:
        raise SystemExit(f"{user_js}: {e}. Fix the Algone marker lines by hand, then run again.")
    current = read_pointer(profile)
    same = current is not None and os.path.normcase(str(current)) == os.path.normcase(str(addon))
    if dry_run:
        if not same:
            log(f"would point {profile.name} at {addon.name}")
        if legacy.exists():
            log(f"would remove the old {legacy.name} from {profile.name}")
        if new != old:
            log(f"would update the managed block in {user_js}")
        return "unchanged"
    status = "unchanged"
    if new != old:
        write_atomic(user_js, new)
        log(f"updated user.js in {profile.name}")
        status = "updated"
    if legacy.exists():
        # Two entries for one ID confuse Firefox, so the old copy must go first.
        try:
            legacy.unlink()
            log(f"removed the old {legacy.name} from {profile.name}")
        except PermissionError:
            log(f"{profile.name} is running and holds its old {legacy.name}; run install again after closing it")
            return "pending"
    if not same:
        ext.mkdir(parents=True, exist_ok=True)
        tmp = profile / (ADDON_ID + ".algone-tmp")
        tmp.write_text(ascii_path(addon) + "\n", encoding="ascii")
        os.replace(tmp, pointer)
        log(f"pointed {profile.name} at {addon.name}")
        status = "updated"
    if status == "updated" and profile_in_use(profile):
        log(f"{profile.name} is running; the new version loads at its next start")
    return status


def prune_addon_dirs(addon_root: Path, profiles: dict[str, Path], log, dry_run: bool) -> None:
    """Deletes unpacked builds no profile points to. Firefox drops an add-on whose pointer leads
    nowhere, and a running Firefox may still use the folder it started with, so folders of a mode
    whose profile is running are all kept."""
    if dry_run or not addon_root.is_dir():
        return
    keep = {os.path.normcase(str(p)) for p in (read_pointer(pr) for pr in profiles.values() if pr.is_dir()) if p}
    busy = {m for m, pr in profiles.items() if pr.is_dir() and profile_in_use(pr)}
    for d in addon_root.iterdir():
        mode = d.name.split("-", 1)[0]
        if not d.is_dir() or os.path.normcase(str(d)) in keep or mode in busy:
            continue
        shutil.rmtree(d, ignore_errors=True)
        if not d.exists():
            log(f"deleted the unused build {d.name}")


def uninstall_from_profile(profile: Path, log, dry_run: bool) -> None:
    user_js = profile / "user.js"
    for target in (profile / "extensions" / ADDON_ID, profile / "extensions" / f"{ADDON_ID}.xpi"):
        if target.exists():
            if dry_run:
                log(f"would delete {target}")
            else:
                try:
                    target.unlink()
                    log(f"removed {target.name} from {profile.name}")
                except PermissionError:
                    log(f"could not remove {target.name}: {profile.name} is running; close it and run again")
    if user_js.exists():
        old = read_keep_newlines(user_js)
        try:
            new = user_js_reset(old)
        except UserJsError as e:
            raise SystemExit(f"{user_js}: {e}. Fix the Algone marker lines by hand, then run again.")
        if new != old:
            if dry_run:
                log(f"would put Firefox's defaults back in {user_js}")
            else:
                write_atomic(user_js, new)
                log(f"put Firefox's defaults back in {profile.name}\\user.js")


# ---------------------------------------------------------------- fun profile


def _backup(source: sqlite3.Connection, dst: Path) -> None:
    """Writes a consistent copy of `source` to a short temp path first (SQLite and long paths do not
    mix well), then moves it into place."""
    with tempfile.TemporaryDirectory(prefix="algone-db-") as tmp:
        out = Path(tmp) / "copy.sqlite"
        dest = sqlite3.connect(out)
        try:
            source.backup(dest)
        finally:
            dest.close()
        shutil.copyfile(out, long_path(dst))


def backup_sqlite(src: Path, dst: Path) -> None:
    """Copies a SQLite database that Firefox may have open, using SQLite's backup API (read only).
    If Firefox holds an exclusive lock, copies the database and its WAL to a temp folder first."""
    try:
        source = sqlite3.connect(f"{src.as_uri()}?mode=ro", uri=True, timeout=2)
        try:
            # Python's backup() retries forever while the database is locked, so first make sure
            # it can be read at all; a lock makes this raise and we take the copy route below.
            source.execute("select count(*) from sqlite_master").fetchone()
            _backup(source, dst)
        finally:
            source.close()
        return
    except sqlite3.Error:
        pass
    with tempfile.TemporaryDirectory(prefix="algone-sqlite-") as tmp:
        copy = Path(tmp) / "db.sqlite"
        for suffix in ("", "-wal"):
            part = long_path(src) + suffix
            if os.path.exists(part):
                shutil.copyfile(part, str(copy) + suffix)
        source = sqlite3.connect(copy)
        try:
            _backup(source, dst)
        finally:
            source.close()


def long_path(p: Path) -> str:
    """Site storage paths can pass Windows' 260-character limit; the extended-length prefix lifts it."""
    prefix = "\\\\?\\"
    text = str(p.resolve())
    return text if text.startswith(prefix) else prefix + text


def _short(text: str) -> str:
    """Drops the extended-length prefix that long_path adds."""
    prefix = "\\\\?\\"
    return text[len(prefix):] if text.startswith(prefix) else text


def copy_tree_tolerant(src: Path, dst: Path) -> int:
    """Copies a folder, skipping files another process has locked. Returns how many were skipped."""
    skipped = 0
    src_l, dst_l = long_path(src), long_path(dst)
    for root, _dirs, files in os.walk(src_l):
        rel = os.path.relpath(root, src_l)
        out = os.path.normpath(os.path.join(dst_l, rel))
        os.makedirs(out, exist_ok=True)
        for f in files:
            if f.endswith((".lock", "-journal", "-wal", "-shm")) or f == ".parentlock":
                continue
            try:
                if f.endswith(".sqlite"):
                    # One consistent copy that includes the WAL, not two files copied at different moments.
                    try:
                        backup_sqlite(Path(_short(os.path.join(root, f))), Path(_short(os.path.join(out, f))))
                    except sqlite3.DatabaseError:  # not really SQLite: copy it as it is
                        shutil.copy2(os.path.join(root, f), os.path.join(out, f))
                else:
                    shutil.copy2(os.path.join(root, f), os.path.join(out, f))
            except (OSError, sqlite3.Error):
                skipped += 1
    return skipped


def seed_fun_profile(profile: Path, source: Path, log) -> None:
    """Creates a new profile folder with the signed-in profile's cookies, site storage and add-ons.
    Only reads from `source`. Prints counts, never contents."""
    tmp = profile.with_name(profile.name + ".algone-new")
    if tmp.exists():
        shutil.rmtree(tmp)
    tmp.mkdir(parents=True)
    if source and (source / "cookies.sqlite").exists():
        try:
            backup_sqlite(source / "cookies.sqlite", tmp / "cookies.sqlite")
            log("copied sign-in cookies")
        except (sqlite3.Error, OSError) as e:
            (tmp / "cookies.sqlite").unlink(missing_ok=True)
            log(f"WARNING: could not copy cookies ({type(e).__name__}); close Firefox and delete the fun profile to retry")
    else:
        log("WARNING: no signed-in profile found; the fun profile starts signed out")
    sites = source / "storage" / "default" if source else None
    if sites and sites.is_dir():
        copied = skipped = 0
        for site in sites.iterdir():
            # Extension storage is tied to per-profile add-on UUIDs, so it would not carry over.
            if not site.is_dir() or site.name.startswith("moz-extension"):
                continue
            skipped += copy_tree_tolerant(site, tmp / "storage" / "default" / site.name)
            copied += 1
        log(f"copied site storage for {copied} sites ({skipped} locked files skipped)")
    ext = source / "extensions" if source else None
    if ext and ext.is_dir():
        (tmp / "extensions").mkdir()
        n = 0
        for xpi in ext.glob("*.xpi"):
            # Language packs only fit one exact Firefox version, so they would load disabled.
            if xpi.name != f"{ADDON_ID}.xpi" and not xpi.name.startswith("langpack-"):
                shutil.copyfile(xpi, tmp / "extensions" / xpi.name)
                n += 1
        log(f"copied {n} add-ons")
    os.replace(tmp, profile)


def ensure_fun_profile(cfg: dict, log, dry_run: bool, ini: Path) -> None:
    profile = Path(cfg["profiles"]["fun"])
    if not profile.exists():
        source = Path(cfg["cookie_profile"]) if cfg.get("cookie_profile") else None
        if dry_run:
            log(f"would create the fun profile at {profile}, seeded from the signed-in profile")
        else:
            if source and os.path.normcase(str(source.resolve())) == os.path.normcase(str(profile.resolve())):
                raise SystemExit("cookie_profile and the fun profile are the same folder")
            seed_fun_profile(profile, source if source and source.is_dir() else None, log)
            log(f"created the fun profile at {profile}")
    if not ini.exists():
        log(f"no {ini}; skipping the profile list")
        return
    text = read_keep_newlines(ini)  # read_text would turn CRLF into LF and rewrite every line
    new = profiles_ini_add(text, "Fun", str(profile))
    if new is None:
        return
    if dry_run:
        log(f"would add the fun profile to {ini}")
    else:
        shutil.copyfile(ini, ini.with_name(ini.name + ".algone-backup"))
        write_atomic(ini, new)
        log(f"added the fun profile to {ini.name}")


# ---------------------------------------------------------------- main


def policies_apply(text: str, enable: bool) -> str:
    """Developer Edition's policies.json with Algone allowed in private windows (or that entry removed)."""
    data = json.loads(text) if text.strip() else {}
    if not enable and ADDON_ID not in data.get("policies", {}).get("ExtensionSettings", {}):
        return text  # nothing of ours there: leave the file (or its absence) alone
    policies = data.setdefault("policies", {})
    settings = policies.setdefault("ExtensionSettings", {})
    if enable:
        settings[ADDON_ID] = {**settings.get(ADDON_ID, {}), "private_browsing": True}
    else:
        settings.pop(ADDON_ID, None)
        if not settings:
            policies.pop("ExtensionSettings")
        if not policies and len(data) == 1:  # Firefox fails a file that has other keys but no "policies"
            data.pop("policies")
    return json.dumps(data, indent=2) + "\n"


def install_policies(firefox: Path, log, dry_run: bool, enable: bool = True) -> None:
    """Private windows would skip every block, so Algone runs there too (policy file next to firefox.exe)."""
    if not firefox.is_file():
        log("skipped policies.json: Firefox Developer Edition not found")
        return
    path = firefox.parent / "distribution" / "policies.json"
    old = path.read_text(encoding="utf-8") if path.is_file() else ""
    new = policies_apply(old, enable)
    if new == old or json.loads(new) == (json.loads(old) if old.strip() else {}):
        return
    if not dry_run:
        if not enable and json.loads(new) == {}:
            path.unlink()  # only Algone's entry was in it
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            write_atomic(path, new)
    log(f"{'allowed' if enable else 'removed'} Algone in private windows ({path})")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--profiles", default=",".join(MODES), help="modes to install, e.g. draw,money")
    ap.add_argument("--dry-run", action="store_true", help="print what would change, change nothing")
    ap.add_argument("--skip-build", action="store_true", help="reuse the XPIs from the last build")
    ap.add_argument("--uninstall", action="store_true", help="remove the XPIs, the user.js block and the host")
    ap.add_argument("--config", type=Path, help="personal.json to use (default %%LOCALAPPDATA%%\\Algone\\personal.json)")
    ap.add_argument("--host-name", default=HOST_NAME, help=argparse.SUPPRESS)
    ap.add_argument("--profiles-ini", type=Path, help=argparse.SUPPRESS)
    args = ap.parse_args(argv)

    if sys.platform != "win32":
        raise SystemExit("install.py is for Windows")
    modes = [m.strip() for m in args.profiles.split(",") if m.strip()]
    bad = [m for m in modes if m not in MODES]
    if bad or not modes:
        raise SystemExit(f"unknown mode(s) {bad}; choose from {', '.join(MODES)}")
    if not re.fullmatch(r"[a-z0-9_]+(\.[a-z0-9_]+)*", args.host_name):
        raise SystemExit("host name must be lowercase letters, digits, _ and .")

    def log(msg: str) -> None:
        print(("[dry run] " if args.dry_run else "") + msg, flush=True)

    config_path = Path(os.path.expandvars(str(args.config or (state_dir() / "personal.json")))).resolve()
    cfg = load_config(config_path, args.dry_run, log)
    base = config_path.parent
    host_dir = base / "host"
    xpi_dir = base / "xpi"
    ini = args.profiles_ini or (env_path("APPDATA") / "Mozilla" / "Firefox" / "profiles.ini")
    addon_root = base / "addon"
    # Pointers and the host manifest must hold absolute paths: Firefox drops a pointer it cannot follow.
    all_profiles = {m: Path(os.path.expandvars(p)).resolve() for m, p in cfg["profiles"].items() if m in MODES and p}
    missing_cfg = [m for m in modes if m not in all_profiles]
    if missing_cfg:
        raise SystemExit(f"personal.json has no profile path for {', '.join(missing_cfg)}")
    profiles = {m: all_profiles[m] for m in modes}
    cfg = {**cfg, "profiles": {**cfg["profiles"], **{m: str(p) for m, p in all_profiles.items()}}}
    if cfg.get("cookie_profile"):
        cfg["cookie_profile"] = str(Path(os.path.expandvars(cfg["cookie_profile"])).resolve())

    if args.uninstall:
        for m, p in profiles.items():
            if p.is_dir():
                uninstall_from_profile(p, log, args.dry_run)
        prune_addon_dirs(addon_root, all_profiles, log, args.dry_run)
        if set(modes) == set(MODES):
            uninstall_host(host_dir, args.host_name, log, args.dry_run)
            install_policies(Path(cfg.get("firefox", "")), log, args.dry_run, enable=False)
        else:
            log("kept the native host (other modes may still use it)")
        log("uninstalled")
        return 0

    if not cfg.get("mode_file"):
        log("WARNING: mode_file is empty in personal.json; the host will answer the fun fallback")
    if not Path(cfg.get("firefox", "")).is_file():
        log("WARNING: Firefox Developer Edition was not found at the path in personal.json")

    if "fun" in modes:
        ensure_fun_profile(cfg, log, args.dry_run, ini)
    missing = [m for m, p in profiles.items() if not p.is_dir() and not args.dry_run]
    if missing:
        raise SystemExit(f"profile folder missing for {', '.join(missing)}: fix personal.json")

    if args.skip_build:
        xpis = {m: xpi_dir / f"algone-{m}.xpi" for m in modes}
        gone = [str(x) for x in xpis.values() if not x.is_file()]
        if gone:
            raise SystemExit(f"--skip-build but no earlier build: {', '.join(gone)}")
    else:
        xpis = build_xpis(modes, xpi_dir, args.host_name, log, args.dry_run).xpis

    pending = []
    for m, p in profiles.items():
        if args.dry_run:
            addon = addon_root / f"{m}-<build hash>"
        else:
            addon = addon_dir_for(xpis[m], m, addon_root)
            addon_root.mkdir(parents=True, exist_ok=True)
            unpack_addon(xpis[m], addon)
        if install_into_profile(p, addon, log, args.dry_run) == "pending":
            pending.append(m)
    prune_addon_dirs(addon_root, all_profiles, log, args.dry_run)
    install_host(host_dir, args.host_name, log, args.dry_run)
    install_policies(Path(cfg.get("firefox", "")), log, args.dry_run)
    if pending:
        log(f"not finished for {', '.join(pending)} (profile running)")
        return 3
    log("done")
    return 0


if __name__ == "__main__":
    sys.exit(main())
