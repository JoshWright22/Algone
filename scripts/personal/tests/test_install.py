"""Tests for scripts/personal/install.py. Run: py -3.12 -m unittest discover -s scripts/personal/tests

Everything here works in temporary folders; nothing touches real profiles or the registry."""

from __future__ import annotations

import io
import json
import os
import sqlite3
import sys
import tempfile
import unittest
import zipfile
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
import check_profile  # noqa: E402
import install  # noqa: E402

ID = install.ADDON_ID


def make_xpi(path: Path, version: str = "1.0", extra: str = "") -> Path:
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("manifest.json", json.dumps({"manifest_version": 3, "version": version}))
        z.writestr("background.js", f"// {extra}")
    return path


class Logs(list):
    def __call__(self, msg: str) -> None:
        self.append(msg)


class UserJsTests(unittest.TestCase):
    def test_adds_block_and_keeps_the_rest(self):
        old = 'user_pref("a", 1);\nuser_pref("extensions.autoDisableScopes", 15);'
        new = install.user_js_apply(old, install.USER_PREFS)
        self.assertTrue(new.startswith(old + "\n"))
        self.assertIn(install.BEGIN, new)
        self.assertIn('user_pref("xpinstall.signatures.required", false);', new)
        self.assertIn('user_pref("extensions.autoDisableScopes", 0);', new)
        # The block comes last, so its values win over earlier lines.
        self.assertGreater(new.index('"extensions.autoDisableScopes", 0'), new.index('"extensions.autoDisableScopes", 15'))

    def test_idempotent_and_replaces_old_block(self):
        once = install.user_js_apply("", install.USER_PREFS)
        self.assertEqual(install.user_js_apply(once, install.USER_PREFS), once)
        stale = 'x\n// algone-begin\nuser_pref("old", 1);\n// algone-end\ny\n'
        new = install.user_js_apply(stale, install.USER_PREFS)
        self.assertNotIn('"old"', new)
        self.assertEqual(new.count(install.BEGIN), 1)
        self.assertTrue(new.startswith("x\ny\n"))

    def test_remove(self):
        base = 'user_pref("keep", true);\r\n'
        with_block = install.user_js_apply(base, install.USER_PREFS)
        self.assertEqual(install.user_js_remove(with_block), base)
        self.assertEqual(install.user_js_remove(base), base)

    def test_empty_file(self):
        self.assertEqual(install.user_js_remove(install.user_js_apply("", install.USER_PREFS)), "")

    def test_markers_only_as_whole_lines_and_must_pair(self):
        text = 'user_pref("a", "// algone-begin");\nuser_pref("b", 1);\n'
        self.assertEqual(install.user_js_remove(text), text)
        for bad in ["// algone-begin\nx\n", "x\n// algone-end\n", "// algone-begin\n// algone-begin\n// algone-end\n"]:
            with self.subTest(bad=bad), self.assertRaises(install.UserJsError):
                install.user_js_apply(bad, install.USER_PREFS)

    def test_reset_restores_defaults_but_respects_own_lines(self):
        own = 'user_pref("extensions.autoDisableScopes", 3);\n'
        text = install.user_js_apply(own, install.USER_PREFS)
        reset = install.user_js_reset(text)
        self.assertIn('user_pref("xpinstall.signatures.required", true);', reset)
        self.assertIn('user_pref("extensions.startupScanScopes", 0);', reset)
        self.assertEqual(reset.count("extensions.autoDisableScopes"), 1)  # the user's own line wins
        self.assertEqual(install.user_js_apply(reset, install.USER_PREFS), text)  # reinstall replaces it
        once = install.user_js_reset("")
        self.assertEqual(install.user_js_reset(once), once)


class ProfilesIniTests(unittest.TestCase):
    INI = (
        "[General]\nStartWithLastProfile=1\nVersion=2\n\n[Profile1]\nName=default\nIsRelative=1\nPath=Profiles/a.default\nDefault=1\n\n"
        "[Profile0]\nName=default-release\nIsRelative=1\nPath=Profiles/b.default-release\n\n"
        "[Install123]\nDefault=Profiles/b.default-release\nLocked=1\n"
    )

    def test_appends_without_touching_others(self):
        out = install.profiles_ini_add(self.INI, "Fun", r"D:\Modes\fun-profile")
        self.assertTrue(out.startswith(self.INI.rstrip("\n")))
        self.assertTrue(out.endswith("[Profile2]\nName=Fun\nIsRelative=0\nPath=D:\\Modes\\fun-profile\n"))
        self.assertEqual(out.count("Default="), 2)

    def test_already_listed(self):
        out = install.profiles_ini_add(self.INI, "Fun", r"D:\Modes\fun-profile")
        self.assertIsNone(install.profiles_ini_add(out, "Fun", r"d:\modes\FUN-profile"))

    def test_crlf_and_empty(self):
        out = install.profiles_ini_add(self.INI.replace("\n", "\r\n"), "Fun", r"D:\f")
        self.assertNotIn("\n[Profile2]", out.replace("\r\n", "\r\r"))
        self.assertEqual(install.profiles_ini_add("", "Fun", r"D:\f"), "[Profile0]\nName=Fun\nIsRelative=0\nPath=D:\\f\n")

    def test_finds_signed_in_profile(self):
        with tempfile.TemporaryDirectory() as d:
            ini = Path(d) / "Mozilla" / "Firefox" / "profiles.ini"
            ini.parent.mkdir(parents=True)
            ini.write_text(self.INI, encoding="utf-8")
            got = install.find_signed_in_profile(Path(d))
            self.assertTrue(got.endswith("b.default-release"))
            ini.write_text(self.INI.replace("[Install123]\nDefault=Profiles/b.default-release\n", ""), encoding="utf-8")
            self.assertTrue(install.find_signed_in_profile(Path(d)).endswith("b.default-release"))
            self.assertEqual(install.find_signed_in_profile(Path(d) / "none"), "")
            # Developer Edition's own [Install*] section comes first; the release profile still wins.
            ini.write_text("[InstallAAA]\nDefault=Profiles/c.dev-edition-default\n\n" + self.INI, encoding="utf-8")
            self.assertTrue(install.find_signed_in_profile(Path(d)).endswith("b.default-release"))


class ConfigTests(unittest.TestCase):
    def env(self, d: str):
        return mock.patch.dict(os.environ, {"USERPROFILE": d, "LOCALAPPDATA": d, "APPDATA": d})

    def test_creates_with_defaults_and_keeps_values(self):
        with tempfile.TemporaryDirectory() as d, self.env(d):
            path = Path(d) / "Algone" / "personal.json"
            log = Logs()
            cfg = install.load_config(path, False, log)
            self.assertEqual(set(cfg["profiles"]), {"draw", "money", "fun"})
            self.assertEqual(cfg["mode_file"], "")
            saved = json.loads(path.read_text(encoding="utf-8"))
            saved["mode_file"] = "X"
            saved["profiles"]["draw"] = "Y"
            del saved["profiles"]["fun"]
            path.write_text(json.dumps(saved), encoding="utf-8")
            cfg = install.load_config(path, False, log)
            self.assertEqual((cfg["mode_file"], cfg["profiles"]["draw"]), ("X", "Y"))
            self.assertIn("fun", cfg["profiles"])

    def test_dry_run_writes_nothing(self):
        with tempfile.TemporaryDirectory() as d, self.env(d):
            path = Path(d) / "Algone" / "personal.json"
            install.load_config(path, True, Logs())
            self.assertFalse(path.exists())

    def test_bad_json(self):
        with tempfile.TemporaryDirectory() as d, self.env(d):
            path = Path(d) / "personal.json"
            path.write_text("{", encoding="utf-8")
            with self.assertRaises(SystemExit):
                install.load_config(path, False, Logs())


class AddonTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.d = Path(self.tmp.name)
        self.profile = self.d / "profile"
        (self.profile / "extensions").mkdir(parents=True)
        self.root = self.d / "addon"
        self.root.mkdir()

    def tearDown(self):
        self.tmp.cleanup()

    def install(self, xpi: Path, mode: str = "draw", profile: Path | None = None) -> tuple[str, Path]:
        addon = install.addon_dir_for(xpi, mode, self.root)
        install.unpack_addon(xpi, addon)
        return install.install_into_profile(profile or self.profile, addon, Logs(), False), addon

    def test_install_update_and_noop(self):
        x1 = make_xpi(self.d / "a.xpi", "1.0")
        status, a1 = self.install(x1)
        self.assertEqual(status, "updated")
        self.assertEqual(install.read_pointer(self.profile), a1)
        self.assertTrue((a1 / "manifest.json").is_file())
        self.assertIn(install.BEGIN, (self.profile / "user.js").read_text(encoding="utf-8"))
        self.assertEqual(self.install(x1)[0], "unchanged")
        x2 = make_xpi(self.d / "b.xpi", "1.0", extra="new")
        status, a2 = self.install(x2)
        self.assertEqual(status, "updated")
        self.assertNotEqual(a1, a2)
        self.assertEqual(install.read_pointer(self.profile), a2)
        install.prune_addon_dirs(self.root, {"draw": self.profile}, Logs(), False)
        self.assertFalse(a1.exists())
        self.assertTrue(a2.exists())

    def test_prune_keeps_folders_of_running_profiles_and_other_modes(self):
        money = self.d / "money"
        (money / "extensions").mkdir(parents=True)
        _, m1 = self.install(make_xpi(self.d / "m.xpi", "1"), "money", money)
        _, d1 = self.install(make_xpi(self.d / "a.xpi", "1"))
        _, d2 = self.install(make_xpi(self.d / "b.xpi", "2"))
        profiles = {"draw": self.profile, "money": money}
        with mock.patch.object(install, "profile_in_use", return_value=True):
            install.prune_addon_dirs(self.root, profiles, Logs(), False)
        self.assertTrue(d1.exists())
        install.prune_addon_dirs(self.root, profiles, Logs(), False)
        self.assertFalse(d1.exists())
        self.assertTrue(d2.exists() and m1.exists())

    def test_legacy_xpi_removed(self):
        legacy = make_xpi(self.profile / "extensions" / f"{ID}.xpi")
        self.install(make_xpi(self.d / "a.xpi"))
        self.assertFalse(legacy.exists())

    def test_legacy_xpi_locked_means_pending(self):
        legacy = make_xpi(self.profile / "extensions" / f"{ID}.xpi")
        with mock.patch.object(Path, "unlink", side_effect=PermissionError):
            status, _ = self.install(make_xpi(self.d / "a.xpi"))
        self.assertEqual(status, "pending")
        self.assertTrue(legacy.exists())
        self.assertIsNone(install.read_pointer(self.profile))

    def test_dry_run_changes_nothing(self):
        before = sorted(p.name for p in self.profile.rglob("*"))
        status = install.install_into_profile(self.profile, self.root / "draw-x", Logs(), True)
        self.assertEqual(status, "unchanged")
        self.assertEqual(sorted(p.name for p in self.profile.rglob("*")), before)

    def test_uninstall(self):
        (self.profile / "user.js").write_text('user_pref("keep", 1);\n', encoding="utf-8")
        self.install(make_xpi(self.d / "a.xpi"))
        install.uninstall_from_profile(self.profile, Logs(), False)
        self.assertIsNone(install.read_pointer(self.profile))
        text = (self.profile / "user.js").read_text(encoding="utf-8")
        self.assertTrue(text.startswith('user_pref("keep", 1);\n'))
        self.assertIn('user_pref("xpinstall.signatures.required", true);', text)
        install.prune_addon_dirs(self.root, {"draw": self.profile}, Logs(), False)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_unpack_rejects_bad_archives(self):
        bad = self.d / "bad.xpi"
        with zipfile.ZipFile(bad, "w") as z:
            z.writestr("../evil.js", "x")
        with self.assertRaises(SystemExit):
            install.unpack_addon(bad, self.root / "x")
        nomani = self.d / "nomani.xpi"
        with zipfile.ZipFile(nomani, "w") as z:
            z.writestr("sub/manifest.json", "{}")
        with self.assertRaises(SystemExit):
            install.unpack_addon(nomani, self.root / "y")
        self.assertEqual(list(self.root.iterdir()), [])

    def test_zip_extension_puts_manifest_at_root(self):
        src = self.d / "built"
        (src / "css").mkdir(parents=True)
        (src / "manifest.json").write_text("{}", encoding="utf-8")
        (src / "css" / "a.css").write_text("a", encoding="utf-8")
        out = self.d / "out.xpi"
        install.zip_extension(src, out)
        first = out.read_bytes()
        with zipfile.ZipFile(out) as z:
            self.assertEqual(sorted(z.namelist()), ["css/a.css", "manifest.json"])
        install.zip_extension(src, out)
        self.assertEqual(out.read_bytes(), first)  # stable output: same build, same hash


class HostFilesTests(unittest.TestCase):
    def test_bat_and_manifest(self):
        bat = install.host_bat(r"C:\Py\python.exe", Path(r"C:\State\host\algone_host.py"))
        self.assertIn('"C:\\Py\\python.exe" -I "C:\\State\\host\\algone_host.py" %*', bat)
        self.assertIn("py -3.12 -I", bat)
        self.assertTrue(bat.startswith("@echo off\r\n"))
        m = install.host_manifest("algone_mode", Path(r"C:\State\host\algone_mode.bat"))
        self.assertEqual(m["allowed_extensions"], [ID])
        self.assertEqual(m["type"], "stdio")

    def test_host_in_new_non_ascii_folder(self):
        # The 8.3 fallback needs the folder to exist; the host folder is new on a first install.
        fake_reg = mock.MagicMock()
        fake_reg.QueryValueEx.side_effect = OSError
        with tempfile.TemporaryDirectory() as d:
            base = Path(d) / "café"
            base.mkdir()
            try:
                install.ascii_path(base)
            except SystemExit:
                self.skipTest("8.3 names are off on this volume")
            host_dir = base / "host"
            logs = Logs()
            install.install_host(host_dir, "algone_test_host", logs, True)
            self.assertFalse(host_dir.exists())
            with mock.patch.dict(sys.modules, {"winreg": fake_reg}):
                install.install_host(host_dir, "algone_test_host", logs, False)
            bat = (host_dir / "algone_test_host.bat").read_text(encoding="ascii")
            self.assertIn("algone_host.py", bat)
            self.assertTrue((host_dir / "algone_host.py").is_file())

    def test_build_flag_detection(self):
        with mock.patch.object(Path, "read_text", return_value='options: {\n "out-dir": { type: "string" } }'):
            self.assertEqual(install.build_flags_supported(), (False, False))
        src = 'personal: { type: "boolean" },\n "profile-mode": { type: "string" },\n "native-host-name": { type: "string" }'
        with mock.patch.object(Path, "read_text", return_value=src):
            self.assertEqual(install.build_flags_supported(), (True, True))


class FunProfileTests(unittest.TestCase):
    def test_seed_copies_signins_and_addons_only(self):
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "signed-in"
            (src / "extensions").mkdir(parents=True)
            make_xpi(src / "extensions" / "other@addon.xpi")
            make_xpi(src / "extensions" / f"{ID}.xpi")
            make_xpi(src / "extensions" / "langpack-xx@firefox.mozilla.org.xpi")
            site = src / "storage" / "default" / "https+++example.com" / "ls"
            site.mkdir(parents=True)
            (site / "data.sqlite").write_bytes(b"x")  # not a database: copied as it is
            ls = sqlite3.connect(site / "real.sqlite")
            ls.execute("pragma journal_mode=wal")
            ls.execute("create table t (x)")
            ls.execute("insert into t values (7)")
            ls.commit()  # the row sits in the WAL until a checkpoint, as with a running Firefox
            (src / "storage" / "default" / "moz-extension+++abc").mkdir()
            (src / "logins.json").write_text("{}", encoding="utf-8")
            db = sqlite3.connect(src / "cookies.sqlite")
            db.execute("create table moz_cookies (name text)")
            db.execute("insert into moz_cookies values ('n')")
            db.commit()
            db.close()
            before = {p: p.stat().st_mtime_ns for p in src.rglob("*") if not p.name.endswith(("-wal", "-shm"))}
            fun = Path(d) / "fun-profile"
            install.seed_fun_profile(fun, src, Logs())
            after = {p: p.stat().st_mtime_ns for p in src.rglob("*") if not p.name.endswith(("-wal", "-shm"))}
            self.assertEqual(after, before)  # source untouched
            ls.close()
            copied = sqlite3.connect(fun / "storage" / "default" / "https+++example.com" / "ls" / "real.sqlite")
            self.assertEqual(copied.execute("select x from t").fetchone()[0], 7)
            copied.close()
            self.assertFalse((fun / "storage" / "default" / "https+++example.com" / "ls" / "real.sqlite-wal").exists())
            got = sqlite3.connect(fun / "cookies.sqlite")
            self.assertEqual(got.execute("select count(*) from moz_cookies").fetchone()[0], 1)
            got.close()
            self.assertTrue((fun / "storage" / "default" / "https+++example.com" / "ls" / "data.sqlite").exists())
            self.assertFalse((fun / "storage" / "default" / "moz-extension+++abc").exists())
            self.assertEqual([p.name for p in (fun / "extensions").iterdir()], ["other@addon.xpi"])
            self.assertFalse((fun / "logins.json").exists())

    def test_backup_falls_back_when_locked(self):
        with tempfile.TemporaryDirectory() as d:
            src = Path(d) / "cookies.sqlite"
            db = sqlite3.connect(src)
            db.execute("create table t (x)")
            db.execute("insert into t values (1)")
            db.commit()
            db.execute("pragma locking_mode=exclusive")
            db.execute("begin exclusive")
            try:
                dst = Path(d) / "copy.sqlite"
                install.backup_sqlite(src, dst)
                got = sqlite3.connect(dst)
                self.assertEqual(got.execute("select x from t").fetchone()[0], 1)
                got.close()
            finally:
                db.rollback()
                db.close()

    def test_ensure_keeps_crlf_in_profiles_ini(self):
        with tempfile.TemporaryDirectory() as d:
            ini = Path(d) / "profiles.ini"
            original = ProfilesIniTests.INI.replace("\n", "\r\n").encode("utf-8")
            ini.write_bytes(original)
            install.ensure_fun_profile({"profiles": {"fun": str(Path(d) / "fun")}, "cookie_profile": ""}, Logs(), False, ini)
            data = ini.read_bytes()
            self.assertTrue(data.startswith(original.rstrip(b"\r\n")))
            self.assertNotIn(b"\n", data.replace(b"\r\n", b""))

    def test_ensure_registers_once_and_never_seeds_over_source(self):
        with tempfile.TemporaryDirectory() as d:
            ini = Path(d) / "profiles.ini"
            ini.write_text(ProfilesIniTests.INI, encoding="utf-8")
            cfg = {"profiles": {"fun": str(Path(d) / "fun")}, "cookie_profile": ""}
            install.ensure_fun_profile(cfg, Logs(), False, ini)
            install.ensure_fun_profile(cfg, Logs(), False, ini)
            text = ini.read_text(encoding="utf-8")
            self.assertEqual(text.count("Name=Fun"), 1)
            self.assertTrue((Path(d) / "fun").is_dir())
            same = {"profiles": {"fun": str(Path(d) / "x")}, "cookie_profile": str(Path(d) / "x")}
            with self.assertRaises(SystemExit):
                install.ensure_fun_profile(same, Logs(), False, ini)


class MainTests(unittest.TestCase):
    """Runs main() end to end with a fake build and no registry writes."""

    def test_install_rerun_uninstall(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            profiles = {m: d / m for m in install.MODES}
            for p in profiles.values():
                p.mkdir()
            cfg = d / "state" / "personal.json"
            cfg.parent.mkdir()
            cfg.write_text(json.dumps({"mode_file": "m", "profiles": {m: str(p) for m, p in profiles.items()},
                                       "firefox": "", "nightly_log": "", "cookie_profile": ""}), encoding="utf-8")
            (d / "state" / "xpi").mkdir()
            for m in install.MODES:
                make_xpi(d / "state" / "xpi" / f"algone-{m}.xpi", extra=m)
            ini = d / "profiles.ini"
            ini.write_text("", encoding="utf-8")
            args = ["--config", str(cfg), "--skip-build", "--profiles-ini", str(ini)]
            with mock.patch.object(install, "install_host") as host, mock.patch.dict(os.environ, {"USERPROFILE": str(d), "LOCALAPPDATA": str(d), "APPDATA": str(d)}), redirect_stdout(io.StringIO()) as out:
                self.assertEqual(install.main(args), 0)
                host.assert_called_once()
                first = {m: install.read_pointer(p) for m, p in profiles.items()}
                self.assertEqual(len(set(first.values())), 3)
                self.assertEqual(install.main(args), 0)
                self.assertNotIn("pointed", out.getvalue().split("done")[1])
                with mock.patch.object(install, "uninstall_host") as unhost:
                    self.assertEqual(install.main(["--config", str(cfg), "--uninstall", "--profiles", "draw"]), 0)
                    unhost.assert_not_called()
                    self.assertIsNone(install.read_pointer(profiles["draw"]))
                    self.assertIsNotNone(install.read_pointer(profiles["money"]))
                    self.assertEqual(install.main(["--config", str(cfg), "--uninstall"]), 0)
                    unhost.assert_called_once()
            self.assertEqual(list((d / "state" / "addon").iterdir()), [])
            self.assertIn("Name=Fun", ini.read_text(encoding="utf-8"))

    def test_relative_config_gives_absolute_paths(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / "draw").mkdir()
            (d / "personal.json").write_text(json.dumps({"mode_file": "m", "profiles": {"draw": "draw"}}), encoding="utf-8")
            (d / "xpi").mkdir()
            make_xpi(d / "xpi" / "algone-draw.xpi")
            cwd = os.getcwd()
            os.chdir(d)
            env = {"USERPROFILE": str(d), "LOCALAPPDATA": str(d), "APPDATA": str(d)}
            try:
                with mock.patch.object(install, "install_host"), mock.patch.dict(os.environ, env), redirect_stdout(io.StringIO()):
                    self.assertEqual(install.main(["--config", "personal.json", "--profiles", "draw", "--skip-build"]), 0)
            finally:
                os.chdir(cwd)
            pointer = install.read_pointer(d / "draw")
            self.assertTrue(pointer.is_absolute() and pointer.is_dir())

    def test_ascii_path(self):
        self.assertEqual(install.ascii_path("C:\\plain\\path"), "C:\\plain\\path")
        with tempfile.TemporaryDirectory() as d:
            odd = Path(d) / "caf\u00e9"
            odd.mkdir()
            try:
                got = install.ascii_path(odd)
            except SystemExit:
                return  # 8.3 names are off on this volume: refusing is the right answer
            self.assertTrue(got.isascii() and Path(got).is_dir())

    def test_rejects_unknown_mode(self):
        with self.assertRaises(SystemExit):
            install.main(["--profiles", "sleep", "--dry-run"])


class CheckProfileTests(unittest.TestCase):
    def test_reads_extensions_json(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)
            self.assertIsNone(check_profile.addon_entry(p))
            (p / "extensions.json").write_text(json.dumps({"addons": [
                {"id": "x"}, {"id": ID, "version": "1", "active": True, "userDisabled": False, "appDisabled": False},
            ]}), encoding="utf-8")
            e = check_profile.addon_entry(p)
            self.assertEqual(e["version"], "1")
            self.assertTrue(check_profile.healthy(e))
            self.assertFalse(check_profile.healthy({**e, "userDisabled": True}))
            self.assertFalse(check_profile.profile_in_use(p))


if __name__ == "__main__":
    unittest.main()


class PoliciesTest(unittest.TestCase):
    def test_allows_private_windows_and_keeps_other_policies(self):
        old = json.dumps({"policies": {"DisableTelemetry": True, "ExtensionSettings": {"x@y": {"installation_mode": "blocked"}}}})
        new = json.loads(install.policies_apply(old, True))
        self.assertTrue(new["policies"]["DisableTelemetry"])
        self.assertEqual(new["policies"]["ExtensionSettings"]["x@y"], {"installation_mode": "blocked"})
        self.assertEqual(new["policies"]["ExtensionSettings"][install.ADDON_ID], {"private_browsing": True})

    def test_starts_from_nothing_and_removes_cleanly(self):
        on = install.policies_apply("", True)
        self.assertTrue(json.loads(on)["policies"]["ExtensionSettings"][install.ADDON_ID]["private_browsing"])
        self.assertEqual(json.loads(install.policies_apply(on, False)), {})
        other = json.dumps({"policies": {"DisableTelemetry": True}})
        self.assertEqual(install.policies_apply(other, False), other)
        extra = json.dumps({"x": 1, "policies": {"ExtensionSettings": {install.ADDON_ID: {"private_browsing": True}}}})
        self.assertEqual(json.loads(install.policies_apply(extra, False)), {"x": 1, "policies": {}})

    def test_uninstall_without_policies_file_writes_nothing(self):
        with tempfile.TemporaryDirectory() as d:
            ff = Path(d) / "firefox.exe"
            ff.write_text("")
            lines: list[str] = []
            install.install_policies(ff, lines.append, False, enable=False)
            self.assertFalse((Path(d) / "distribution").exists())
            self.assertEqual(lines, [])
            install.install_policies(ff, lines.append, False)
            install.install_policies(ff, lines.append, False, enable=False)
            self.assertFalse((Path(d) / "distribution" / "policies.json").exists())

    def test_writes_next_to_firefox_only_when_changed(self):
        with tempfile.TemporaryDirectory() as d:
            ff = Path(d) / "firefox.exe"
            ff.write_text("")
            lines: list[str] = []
            install.install_policies(ff, lines.append, False)
            install.install_policies(ff, lines.append, False)
            self.assertEqual(len(lines), 1)
            self.assertTrue((Path(d) / "distribution" / "policies.json").is_file())
