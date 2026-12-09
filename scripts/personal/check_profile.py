"""Starts Firefox Developer Edition on a profile the plain way (headless, no automation), waits,
closes it again, and reports Algone's entry in that profile's extensions.json.

    py -3.12 scripts/personal/check_profile.py --profile <dir> [--firefox <exe>] [--seconds 12] [--json]

Exit code 0 when Algone is installed, active and not disabled; 1 otherwise; 2 when the profile is
in use. Only the Firefox process this script started is closed.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ADDON_ID = "algone@joshwright22.github.io"


def default_firefox() -> Path | None:
    base = os.environ.get("LOCALAPPDATA")
    return Path(base) / "Firefox Developer Edition" / "firefox.exe" if base else None


def profile_in_use(profile: Path) -> bool:
    lock = profile / "parent.lock"
    if not lock.exists():
        return False
    try:
        with open(lock, "r+b"):
            return False
    except OSError:
        return True


def addon_entry(profile: Path, addon_id: str = ADDON_ID) -> dict | None:
    try:
        data = json.loads((profile / "extensions.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    for a in data.get("addons", []):
        if a.get("id") == addon_id:
            keys = ("version", "active", "userDisabled", "appDisabled", "softDisabled", "signedState",
                    "location", "updateDate", "visible")
            return {k: a.get(k) for k in keys}
    return None


def run_once(firefox: Path, profile: Path, seconds: float) -> None:
    flags = subprocess.CREATE_NEW_PROCESS_GROUP if sys.platform == "win32" else 0
    args = [str(firefox), "-headless", "-no-remote", "-profile", str(profile), "about:blank"]
    p = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=flags)
    try:
        time.sleep(seconds)
    finally:
        # Close only the tree we started (Firefox's own child processes included).
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(p.pid)], capture_output=True)
        p.wait(timeout=30)
    for _ in range(50):  # wait for the lock to be released
        if not profile_in_use(profile):
            break
        time.sleep(0.2)


def healthy(entry: dict | None) -> bool:
    return bool(entry and entry.get("active") and not entry.get("userDisabled") and not entry.get("appDisabled"))


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--profile", type=Path, required=True)
    ap.add_argument("--firefox", type=Path, default=default_firefox())
    ap.add_argument("--seconds", type=float, default=12)
    ap.add_argument("--runs", type=int, default=1, help="start and close Firefox this many times")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)
    if not args.firefox or not args.firefox.is_file():
        print("Firefox Developer Edition not found; pass --firefox", file=sys.stderr)
        return 1
    if profile_in_use(args.profile):
        print("profile is in use; close that Firefox first", file=sys.stderr)
        return 2
    for _ in range(args.runs):
        run_once(args.firefox, args.profile, args.seconds)
    entry = addon_entry(args.profile)
    ok = healthy(entry)
    if args.json:
        print(json.dumps({"ok": ok, "addon": entry}))
    else:
        print(("ok   " if ok else "FAIL ") + json.dumps(entry))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
