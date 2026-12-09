"""Algone native messaging host `algone_mode` (stdlib only, Python 3.12).

Firefox starts this program and talks to it over stdio. Each message is a 4-byte little-endian
length followed by that many bytes of UTF-8 JSON, in both directions. The host answers every
message until stdin closes, so it serves both `runtime.sendNativeMessage` (one message, then
Firefox closes stdin) and `runtime.connectNative` (a long-lived port).

Requests:
  {"t": "getMode"} -> {"mode", "since", "task"?, "allow"?, "block"?}
  {"t": "ping"}    -> {"ok": true, "version": VERSION}
  anything else    -> {"error": "..."}

The mode comes from the PC's mode file. Its path is the env var ALGONE_MODE_FILE, else `mode_file`
in personal.json: env ALGONE_CONFIG, else the personal.json one folder above this script (where
install.py puts it), else %LOCALAPPDATA%\\Algone\\personal.json.
A missing or bad file answers {"mode": "fun", "since": "", "error": "..."}.

The host never crashes on bad input and never writes anything but protocol messages to stdout.
"""

from __future__ import annotations

import json
import os
import struct
import sys
from pathlib import Path
from typing import Any, BinaryIO

VERSION = 1
MODES = ("draw", "money", "fun")
FALLBACK_MODE = "fun"
# Firefox caps messages to the host at 4 GB; nothing we accept is near this size.
MAX_REQUEST = 1024 * 1024
MAX_MODE_FILE = 256 * 1024
MAX_LIST = 200
MAX_ITEM = 300


def config_path() -> Path | None:
    override = os.environ.get("ALGONE_CONFIG")
    if override:
        return Path(override)
    # install.py puts the host in <state>\host\ next to <state>\personal.json.
    beside = Path(__file__).resolve().parent.parent / "personal.json"
    if beside.is_file():
        return beside
    base = os.environ.get("LOCALAPPDATA")
    return Path(base) / "Algone" / "personal.json" if base else None


def mode_file_path() -> tuple[Path | None, str]:
    """Returns (path, error). The error is empty when a path was found."""
    env = os.environ.get("ALGONE_MODE_FILE")
    if env:
        return Path(env), ""
    cfg = config_path()
    if cfg is None:
        return None, "no ALGONE_MODE_FILE and no LOCALAPPDATA"
    try:
        data = json.loads(cfg.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return None, "personal.json not found"
    except (OSError, ValueError) as e:
        return None, f"personal.json unreadable: {type(e).__name__}"
    path = data.get("mode_file") if isinstance(data, dict) else None
    if not isinstance(path, str) or not path:
        return None, "personal.json has no mode_file"
    return Path(os.path.expandvars(path)), ""


def _clean_list(value: Any) -> list[str] | None:
    if not isinstance(value, list):
        return None
    out = [x for x in value if isinstance(x, str) and 0 < len(x) < MAX_ITEM][:MAX_LIST]
    return out or None


def fallback(error: str) -> dict[str, Any]:
    return {"mode": FALLBACK_MODE, "since": "", "error": error}


def read_mode(path: Path | None = None) -> dict[str, Any]:
    """Reads the mode file and returns the reply for getMode. Never raises."""
    try:
        if path is None:
            path, err = mode_file_path()
            if path is None:
                return fallback(err)
        try:
            with open(path, "rb") as f:
                raw = f.read(MAX_MODE_FILE + 1)
        except FileNotFoundError:
            return fallback("mode file not found")
        except OSError as e:
            return fallback(f"mode file unreadable: {type(e).__name__}")
        if len(raw) > MAX_MODE_FILE:
            return fallback("mode file too large")
        try:
            data = json.loads(raw.decode("utf-8-sig"))
        except (UnicodeDecodeError, ValueError):
            return fallback("mode file is not valid JSON")
        if not isinstance(data, dict):
            return fallback("mode file is not a JSON object")
        mode = data.get("mode")
        if mode not in MODES:
            return fallback(f"unknown mode {str(mode)[:40]!r}")
        since = data.get("since")
        reply: dict[str, Any] = {"mode": mode, "since": since if isinstance(since, str) else ""}
        task = data.get("task")
        if isinstance(task, str) and task:
            reply["task"] = task[:MAX_ITEM]
        for key in ("allow", "block"):
            items = _clean_list(data.get(key))
            if items:
                reply[key] = items
        return reply
    except Exception as e:  # last resort: the browser must always get an answer
        return fallback(f"internal error: {type(e).__name__}")


def handle(request: Any) -> dict[str, Any]:
    if not isinstance(request, dict):
        return {"error": "request must be a JSON object"}
    kind = request.get("t")
    if kind == "getMode":
        return read_mode()
    if kind == "ping":
        return {"ok": True, "version": VERSION}
    return {"error": f"unknown request {str(kind)[:40]!r}"}


def _read_exact(stream: BinaryIO, n: int) -> bytes:
    chunks = []
    while n > 0:
        chunk = stream.read(n)
        if not chunk:
            break
        chunks.append(chunk)
        n -= len(chunk)
    return b"".join(chunks)


def _skip(stream: BinaryIO, n: int) -> bool:
    while n > 0:
        chunk = stream.read(min(n, 65536))
        if not chunk:
            return False
        n -= len(chunk)
    return True


def encode(message: dict[str, Any]) -> bytes:
    # ASCII escapes keep any string (even a lone surrogate from a bad mode file) encodable.
    body = json.dumps(message, ensure_ascii=True, separators=(",", ":")).encode("ascii")
    return struct.pack("<I", len(body)) + body


def serve(stdin: BinaryIO, stdout: BinaryIO) -> int:
    """Answers messages until stdin closes. Returns the number of messages answered."""
    answered = 0
    while True:
        header = _read_exact(stdin, 4)
        if len(header) < 4:
            return answered  # stdin closed (a partial header also means the browser went away)
        (length,) = struct.unpack("<I", header)
        if length > MAX_REQUEST:
            if not _skip(stdin, length):
                return answered
            reply: dict[str, Any] = {"error": "request too large"}
        else:
            body = _read_exact(stdin, length)
            if len(body) < length:
                return answered
            try:
                request = json.loads(body.decode("utf-8"))
            except (UnicodeDecodeError, ValueError, RecursionError):  # deep nesting: RecursionError
                reply = {"error": "request is not valid JSON"}
            else:
                try:
                    reply = handle(request)
                except Exception as e:
                    reply = {"error": f"internal error: {type(e).__name__}"}
        try:
            stdout.write(encode(reply))
            stdout.flush()
        except OSError:
            return answered  # the browser closed our stdout
        answered += 1


def main() -> int:
    if sys.stdin is None or sys.stdout is None:
        return 1
    if sys.platform == "win32":
        import msvcrt

        msvcrt.setmode(sys.stdin.fileno(), os.O_BINARY)
        msvcrt.setmode(sys.stdout.fileno(), os.O_BINARY)
    serve(sys.stdin.buffer, sys.stdout.buffer)
    return 0


if __name__ == "__main__":
    sys.exit(main())
