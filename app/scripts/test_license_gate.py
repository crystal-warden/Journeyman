#!/usr/bin/env python3
"""The licence gate must catch copyleft, not merely pass. Run: python3 scripts/test_license_gate.py"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import license_gate as g  # noqa: E402

ALLOW = g.policy()


class Expressions(unittest.TestCase):
    def test_spdx_evaluation(self):
        cases = {
            "MIT": "allowed",
            "MIT OR Apache-2.0": "allowed",
            "MIT/Apache-2.0": "allowed",
            "GPL-3.0-only": "denied",
            "LGPL-2.1-or-later": "denied",
            "LGPL-3.0-only": "denied",
            "LGPL-2.0-or-later": "denied",
            "GPL-2.0-only": "denied",
            "AGPL-3.0-or-later": "denied",
            "MIT AND GPL-3.0": "denied",
            "MIT OR LGPL-2.1": "allowed",           # we take the permissive choice
            "AGPL-3.0": "denied",
            "MIT OR GPL-3.0": "allowed",            # a permissive choice exists
            "MIT AND LGPL-2.1": "denied",           # both apply
            "(MIT OR Apache-2.0) AND Unicode-3.0": "allowed",
            "Apache-2.0 WITH LLVM-exception": "allowed",
            "GPL-2.0 WITH Classpath-exception-2.0": "denied",
            "Sleepycat": "denied",
            "SomethingNew-1.0": "review",
        }
        for expr, want in cases.items():
            self.assertEqual(g.verdict(expr, ALLOW), want, expr)


class Policy(unittest.TestCase):
    def test_the_allow_list_holds_no_gpl_agpl_or_lgpl(self):
        for lic in ALLOW:
            self.assertIsNone(g.COPYLEFT.match(lic), f"{lic} must not be allowed")


LOCK = """version = 4

[[package]]
name = "{name}"
version = "1.0.0"
source = "registry+https://github.com/rust-lang/crates.io-index"
"""


def make_app(tmp, crate_license="MIT", npm_license="MIT", bundled_license="MIT", exception=None, own="Apache-2.0"):
    """A small app folder the gate can check: one crate, one npm package, one bundled entry, our own manifests."""
    for d in ("licenses", "src-tauri"):
        os.makedirs(os.path.join(tmp, d), exist_ok=True)
    shutil.copy(os.path.join(g.APP, "src-tauri", "deny.toml"), os.path.join(tmp, "src-tauri", "deny.toml"))
    open(os.path.join(tmp, "src-tauri", "Cargo.lock"), "w").write(LOCK.format(name="somecrate"))
    open(os.path.join(tmp, "src-tauri", "Cargo.toml"), "w").write(f'[package]\nname = "app"\nlicense = "{own}"\n')
    json.dump({"somecrate@1.0.0": crate_license}, open(os.path.join(tmp, "licenses", "crate-license-cache.json"), "w"))
    json.dump({"license": own}, open(os.path.join(tmp, "package.json"), "w"))
    json.dump({"packages": {"node_modules/somepkg": {"version": "1.0.0", "license": npm_license}}},
              open(os.path.join(tmp, "package-lock.json"), "w"))
    item = {"name": "sometool", "paths": [], "license": bundled_license}
    if exception:
        item["exception"] = exception
    json.dump({"bundled": [item]}, open(os.path.join(tmp, "licenses", "bundled.json"), "w"))


def run_gate(tmp):
    return subprocess.run([sys.executable, os.path.join(HERE, "license_gate.py"), "--offline", "--app-dir", tmp],
                          capture_output=True, text=True)


class Rule(unittest.TestCase):
    """The rule of 2026-11-27: no GPL or AGPL anywhere we ship, no copyleft in our own code, packs, crates,
    npm packages or bundled binaries and models, and LGPL only as AppImage system libraries (never one of these)."""

    def check(self, want, **kw):
        with tempfile.TemporaryDirectory() as tmp:
            make_app(tmp, **kw)
            r = run_gate(tmp)
            self.assertEqual(r.returncode, want, r.stdout + r.stderr)
            return r.stdout

    def test_a_clean_app_passes(self):
        self.check(0)

    def test_an_lgpl_crate_fails(self):
        self.assertIn("crate somecrate 1.0.0: LGPL-2.1-or-later", self.check(1, crate_license="LGPL-2.1-or-later"))

    def test_an_lgpl_npm_package_fails(self):
        self.assertIn("npm somepkg 1.0.0: LGPL-3.0-only", self.check(1, npm_license="LGPL-3.0-only"))

    def test_an_lgpl_bundled_entry_fails(self):
        self.assertIn("bundled sometool", self.check(1, bundled_license="LGPL-2.0-or-later"))

    def test_no_written_exception_excuses_a_bundled_lgpl_gpl_or_agpl_entry(self):
        for lic in ("LGPL-2.1-only", "GPL-3.0-only", "AGPL-3.0-only"):
            self.check(1, bundled_license=lic, exception="A separate program, never linked.")

    def test_gpl_and_agpl_crates_and_packages_fail(self):
        self.check(1, crate_license="GPL-3.0-only")
        self.check(1, crate_license="AGPL-3.0-or-later")
        self.check(1, npm_license="GPL-2.0")
        self.check(1, npm_license="AGPL-3.0")

    def test_other_copyleft_in_a_bundled_model_fails(self):
        self.check(1, bundled_license="CC-BY-SA-4.0")

    def test_our_own_code_may_not_be_copyleft(self):
        self.assertIn("own code package.json", self.check(1, own="GPL-3.0-only"))
        self.assertIn("own code package.json", self.check(1, own="LGPL-3.0-only"))

    def test_a_permissive_choice_in_a_dual_license_passes(self):
        self.check(0, crate_license="MIT OR LGPL-2.1-or-later")

    def test_weak_copyleft_crates_are_listed_not_failed(self):
        out = self.check(0, crate_license="MPL-2.0")
        self.assertIn("WEAK COPYLEFT", out)
        self.assertIn("crate somecrate 1.0.0: MPL-2.0", out)


class BinaryScan(unittest.TestCase):
    def test_berkeley_db_in_a_pack_toolchain_fails_the_gate(self):
        with tempfile.TemporaryDirectory() as pack:
            json.dump({"third_party": {}}, open(os.path.join(pack, "manifest.json"), "w"))
            lib = os.path.join(pack, "toolchain", "x", "lib-dynload")
            os.makedirs(lib)
            with open(os.path.join(lib, "_dbm.so"), "wb") as f:
                f.write(b"\x7fELF" + b"\0" * 2000 + b"Berkeley DB 6.0.19: (May 31, 2013)" + b"\0" * 100)
            self.assertTrue(g.scan_binaries(os.path.join(pack, "toolchain")))
            r = subprocess.run([sys.executable, os.path.join(HERE, "license_gate.py"), "--offline", "--pack", pack],
                               capture_output=True, text=True)
            self.assertEqual(r.returncode, 1, r.stdout)
            self.assertIn("Berkeley DB 6.x (AGPL-3.0)", r.stdout)

    def test_a_copyleft_vendored_crate_fails_the_gate(self):
        with tempfile.TemporaryDirectory() as pack:
            json.dump({"third_party": {}}, open(os.path.join(pack, "manifest.json"), "w"))
            crate = os.path.join(pack, "toolchain", "vendor", "badcrate")
            os.makedirs(crate)
            open(os.path.join(crate, "Cargo.toml"), "w").write(
                '[package]\nname = "badcrate"\nversion = "1.0.0"\nlicense = "GPL-3.0-or-later"\n')
            r = subprocess.run([sys.executable, os.path.join(HERE, "license_gate.py"), "--offline", "--pack", pack],
                               capture_output=True, text=True)
            self.assertEqual(r.returncode, 1, r.stdout)
            self.assertIn("badcrate", r.stdout)


if __name__ == "__main__":
    unittest.main()
