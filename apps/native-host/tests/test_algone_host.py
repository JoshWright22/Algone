"""Tests for the native host. Run: py -3.12 -m unittest discover -s apps/native-host/tests"""

from __future__ import annotations

import io
import json
import os
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
HOST = HERE.parent / "algone_host.py"
sys.path.insert(0, str(HERE.parent))
import algone_host  # noqa: E402


def frame(obj) -> bytes:
    body = json.dumps(obj).encode("utf-8") if not isinstance(obj, bytes) else obj
    return struct.pack("<I", len(body)) + body


def unframe_all(data: bytes) -> list:
    out, i = [], 0
    while i < len(data):
        (n,) = struct.unpack("<I", data[i : i + 4])
        out.append(json.loads(data[i + 4 : i + 4 + n].decode("utf-8")))
        i += 4 + n
    return out


class ModeFileTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.path = Path(self.dir.name) / "mode.json"
        self.env = mock.patch.dict(os.environ, {"ALGONE_MODE_FILE": str(self.path)})
        self.env.start()

    def tearDown(self):
        self.env.stop()
        self.dir.cleanup()

    def write(self, text: str | bytes):
        if isinstance(text, bytes):
            self.path.write_bytes(text)
        else:
            self.path.write_text(text, encoding="utf-8")

    def test_today_format(self):
        self.write('{"mode":"money","since":"2026-12-08 20:14"}')
        self.assertEqual(algone_host.read_mode(), {"mode": "money", "since": "2026-12-08 20:14"})

    def test_extra_fields_dropped_and_optional_ones_kept(self):
        self.write(json.dumps({
            "mode": "draw", "since": "x", "place": "somewhere", "place_since": "y",
            "task": "sketch hands", "allow": ["a.com", "", 5, "b.com"], "block": [],
        }))
        self.assertEqual(algone_host.read_mode(), {
            "mode": "draw", "since": "x", "task": "sketch hands", "allow": ["a.com", "b.com"],
        })

    def test_lists_are_capped(self):
        self.write(json.dumps({"mode": "fun", "since": "", "block": ["x" * 400] + [f"s{i}.com" for i in range(500)]}))
        reply = algone_host.read_mode()
        self.assertEqual(len(reply["block"]), 200)
        self.assertEqual(reply["block"][0], "s0.com")

    def test_bom_is_accepted(self):
        self.write(b'\xef\xbb\xbf{"mode":"draw","since":"s"}')
        self.assertEqual(algone_host.read_mode()["mode"], "draw")

    def test_missing_file(self):
        reply = algone_host.read_mode()
        self.assertEqual(reply["mode"], "fun")
        self.assertEqual(reply["since"], "")
        self.assertIn("not found", reply["error"])

    def test_bad_files(self):
        for text in ["", "{", "[1,2]", '"money"', '{"mode":"sleep"}', '{"mode":null}', b"\xff\xfe\x00"]:
            with self.subTest(text=text):
                self.write(text)
                reply = algone_host.read_mode()
                self.assertEqual(reply["mode"], "fun")
                self.assertIn("error", reply)

    def test_non_string_since(self):
        self.write('{"mode":"money","since":12}')
        self.assertEqual(algone_host.read_mode(), {"mode": "money", "since": ""})

    def test_directory_instead_of_file(self):
        self.path.mkdir()
        self.assertEqual(algone_host.read_mode()["mode"], "fun")


class ConfigTests(unittest.TestCase):
    def test_mode_file_from_personal_json(self):
        with tempfile.TemporaryDirectory() as d:
            mode = Path(d) / "m.json"
            mode.write_text('{"mode":"draw","since":"t"}', encoding="utf-8")
            cfg = Path(d) / "personal.json"
            cfg.write_text(json.dumps({"mode_file": str(mode)}), encoding="utf-8")
            env = {k: v for k, v in os.environ.items() if k != "ALGONE_MODE_FILE"}
            env["ALGONE_CONFIG"] = str(cfg)
            with mock.patch.dict(os.environ, env, clear=True):
                self.assertEqual(algone_host.read_mode(), {"mode": "draw", "since": "t"})

    def test_localappdata_lookup(self):
        with tempfile.TemporaryDirectory() as d:
            (Path(d) / "Algone").mkdir()
            mode = Path(d) / "m.json"
            mode.write_text('{"mode":"money","since":"t"}', encoding="utf-8")
            (Path(d) / "Algone" / "personal.json").write_text(json.dumps({"mode_file": str(mode)}), encoding="utf-8")
            env = {k: v for k, v in os.environ.items() if k not in ("ALGONE_MODE_FILE", "ALGONE_CONFIG")}
            env["LOCALAPPDATA"] = d
            with mock.patch.dict(os.environ, env, clear=True):
                self.assertEqual(algone_host.read_mode()["mode"], "money")

    def test_personal_json_beside_installed_host(self):
        with tempfile.TemporaryDirectory() as d:
            host_dir = Path(d) / "host"
            host_dir.mkdir()
            script = host_dir / "algone_host.py"
            script.write_bytes(HOST.read_bytes())
            mode = Path(d) / "m.json"
            mode.write_text('{"mode":"money","since":"t"}', encoding="utf-8")
            (Path(d) / "personal.json").write_text(json.dumps({"mode_file": str(mode)}), encoding="utf-8")
            env = {k: v for k, v in os.environ.items() if k not in ("ALGONE_MODE_FILE", "ALGONE_CONFIG")}
            env["LOCALAPPDATA"] = str(Path(d) / "elsewhere")
            p = subprocess.run([sys.executable, "-I", str(script)], input=frame({"t": "getMode"}), capture_output=True, env=env, timeout=30)
            self.assertEqual(unframe_all(p.stdout), [{"mode": "money", "since": "t"}])

    def test_bad_or_missing_config(self):
        with tempfile.TemporaryDirectory() as d:
            cfg = Path(d) / "personal.json"
            env = {k: v for k, v in os.environ.items() if k != "ALGONE_MODE_FILE"}
            env["ALGONE_CONFIG"] = str(cfg)
            with mock.patch.dict(os.environ, env, clear=True):
                self.assertIn("not found", algone_host.read_mode()["error"])
                for text in ["nope", "[]", "{}", '{"mode_file":""}', '{"mode_file":3}']:
                    cfg.write_text(text, encoding="utf-8")
                    self.assertEqual(algone_host.read_mode()["mode"], "fun", text)


class ProtocolTests(unittest.TestCase):
    def run_serve(self, data: bytes) -> tuple[int, list]:
        out = io.BytesIO()
        n = algone_host.serve(io.BytesIO(data), out)
        return n, unframe_all(out.getvalue())

    def test_requests(self):
        with mock.patch.object(algone_host, "read_mode", return_value={"mode": "draw", "since": "s"}):
            n, replies = self.run_serve(
                frame({"t": "getMode"}) + frame({"t": "ping"}) + frame({"t": "nope"}) + frame([1]) + frame(b"{bad")
                + frame(b"\xff\xff") + frame({"t": "getMode"})
            )
        self.assertEqual(n, 7)
        self.assertEqual(replies[0], {"mode": "draw", "since": "s"})
        self.assertEqual(replies[1], {"ok": True, "version": algone_host.VERSION})
        self.assertIn("unknown request", replies[2]["error"])
        self.assertIn("error", replies[3])
        self.assertIn("not valid JSON", replies[4]["error"])
        self.assertIn("not valid JSON", replies[5]["error"])
        self.assertEqual(replies[6]["mode"], "draw")

    def test_empty_and_truncated_input(self):
        self.assertEqual(self.run_serve(b""), (0, []))
        self.assertEqual(self.run_serve(b"\x05\x00"), (0, []))
        self.assertEqual(self.run_serve(struct.pack("<I", 10) + b"{}"), (0, []))

    def test_oversized_request_is_skipped(self):
        big = struct.pack("<I", algone_host.MAX_REQUEST + 1) + b" " * (algone_host.MAX_REQUEST + 1)
        n, replies = self.run_serve(big + frame({"t": "ping"}))
        self.assertEqual(n, 2)
        self.assertEqual(replies[0], {"error": "request too large"})
        self.assertTrue(replies[1]["ok"])

    def test_deeply_nested_request_still_replies(self):
        # json.loads raises RecursionError (not ValueError) on deep nesting; the host must answer.
        n, replies = self.run_serve(frame(b"[" * 200000) + frame({"t": "ping"}))
        self.assertEqual(n, 2)
        self.assertIn("not valid JSON", replies[0]["error"])
        self.assertTrue(replies[1]["ok"])

    def test_unicode_reply(self):
        with mock.patch.object(algone_host, "read_mode", return_value={"mode": "draw", "since": "", "task": "dessin é ✏"}):
            _, replies = self.run_serve(frame({"t": "getMode"}))
        self.assertEqual(replies[0]["task"], "dessin é ✏")

    def test_lone_surrogate_in_mode_file(self):
        with tempfile.TemporaryDirectory() as d:
            mode = Path(d) / "mode.json"
            mode.write_text('{"mode":"draw","since":"s","task":"x\\ud800y"}', encoding="utf-8")
            with mock.patch.dict(os.environ, {"ALGONE_MODE_FILE": str(mode)}):
                n, replies = self.run_serve(frame({"t": "getMode"}) + frame({"t": "ping"}))
        self.assertEqual(n, 2)
        self.assertEqual(replies[0]["mode"], "draw")
        self.assertTrue(replies[1]["ok"])

    def test_handler_crash_still_replies(self):
        with mock.patch.object(algone_host, "read_mode", side_effect=RuntimeError("boom")):
            _, replies = self.run_serve(frame({"t": "getMode"}))
        self.assertEqual(replies[0], {"error": "internal error: RuntimeError"})


class ProcessTests(unittest.TestCase):
    """Runs the real script as Firefox would: a child process with piped stdio."""

    def test_round_trip_over_pipes(self):
        with tempfile.TemporaryDirectory() as d:
            mode = Path(d) / "mode.json"
            mode.write_text('{"mode":"money","since":"2026-12-08 20:14"}', encoding="utf-8")
            env = dict(os.environ, ALGONE_MODE_FILE=str(mode))
            args = [sys.executable, "-I", str(HOST), "C:\\fake\\manifest.json", "algone@joshwright22.github.io"]
            start = time.perf_counter()
            p = subprocess.run(args, input=frame({"t": "getMode"}) + frame({"t": "x"}), capture_output=True, env=env, timeout=30)
            elapsed = time.perf_counter() - start
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual(p.stderr, b"")
        replies = unframe_all(p.stdout)
        self.assertEqual(replies[0], {"mode": "money", "since": "2026-12-08 20:14"})
        self.assertIn("error", replies[1])
        self.assertLess(elapsed, 5)

    def test_long_lived_port(self):
        with tempfile.TemporaryDirectory() as d:
            mode = Path(d) / "mode.json"
            mode.write_text('{"mode":"draw","since":"a"}', encoding="utf-8")
            env = dict(os.environ, ALGONE_MODE_FILE=str(mode))
            p = subprocess.Popen([sys.executable, "-I", str(HOST)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env)
            try:
                def ask():
                    p.stdin.write(frame({"t": "getMode"}))
                    p.stdin.flush()
                    (n,) = struct.unpack("<I", p.stdout.read(4))
                    return json.loads(p.stdout.read(n))

                self.assertEqual(ask()["mode"], "draw")
                mode.write_text('{"mode":"fun","since":"b"}', encoding="utf-8")
                self.assertEqual(ask(), {"mode": "fun", "since": "b"})
                p.stdin.close()
                self.assertEqual(p.wait(timeout=10), 0)
            finally:
                if p.poll() is None:
                    p.kill()
                p.stdout.close()


if __name__ == "__main__":
    unittest.main()
