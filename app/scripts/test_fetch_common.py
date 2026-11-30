#!/usr/bin/env python3
"""Tests for fetch_common.py, which the fetch scripts share. Run: python3 scripts/test_fetch_common.py"""
import contextlib
import io
import os
import sys
import tempfile
import unittest
import urllib.error
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import fetch_common  # noqa: E402

ABC = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"


class Sha256(unittest.TestCase):
    def test_a_file_is_hashed_in_chunks_to_lowercase_hex(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "f")
            with open(path, "wb") as f:
                f.write(b"abc")
            self.assertEqual(fetch_common.sha256_file(path), ABC)
            with open(path, "wb") as f:
                f.write(b"x" * (3 * 1024 * 1024 + 5))
            self.assertEqual(len(fetch_common.sha256_file(path)), 64)


class Retry(unittest.TestCase):
    def run_with(self, attempt_once, **kw):
        out = io.StringIO()
        with mock.patch.object(fetch_common.time, "sleep") as sleep, contextlib.redirect_stdout(out):
            try:
                return fetch_common.download_with_retry("t", "thing", attempt_once, **kw), sleep, out.getvalue()
            except SystemExit as e:
                return e, sleep, out.getvalue()

    def test_it_tries_again_after_a_network_failure_and_waits_longer_each_time(self):
        calls = []

        def flaky():
            calls.append(1)
            if len(calls) < 3:
                raise urllib.error.URLError("503")
            return "payload"

        result, sleep, said = self.run_with(flaky)
        self.assertEqual(result, "payload")
        self.assertEqual(len(calls), 3)
        self.assertEqual([c.args[0] for c in sleep.call_args_list], [15, 30])
        self.assertEqual(said.count("trying again"), 2)

    def test_it_gives_up_after_the_attempts_with_a_message(self):
        calls = []

        def never():
            calls.append(1)
            raise TimeoutError("slow")

        result, sleep, _ = self.run_with(never, attempts=4)
        self.assertIsInstance(result, SystemExit)
        self.assertEqual(len(calls), 4)
        self.assertIn("[t] could not download thing after 4 attempts: slow", str(result))
        self.assertEqual(sleep.call_count, 3)

    def test_a_failure_that_is_not_the_network_is_not_retried(self):
        calls = []

        def broken():
            calls.append(1)
            raise ValueError("bug")

        with mock.patch.object(fetch_common.time, "sleep"), self.assertRaises(ValueError):
            fetch_common.download_with_retry("t", "thing", broken)
        self.assertEqual(len(calls), 1)


class Digest(unittest.TestCase):
    def test_the_right_digest_passes(self):
        fetch_common.refuse_unless_digest("t", "a.zip", ABC, ABC)

    def test_a_wrong_digest_stops_the_script_and_says_which_file_and_both_digests(self):
        with self.assertRaises(SystemExit) as cm:
            fetch_common.refuse_unless_digest("fetch-x", "a.zip", ABC, "0" * 64)
        msg = str(cm.exception)
        self.assertIn("[fetch-x] SECURITY: checksum MISMATCH for a.zip", msg)
        self.assertIn(f"expected {ABC}", msg)
        self.assertIn("actual   " + "0" * 64, msg)
        self.assertTrue(msg.endswith("Refusing to install."))

    def test_the_reason_can_be_the_caller_s(self):
        with self.assertRaises(SystemExit) as cm:
            fetch_common.refuse_unless_digest("t", "m", "a", "b", "Refusing. It runs in the app.")
        self.assertTrue(str(cm.exception).endswith("Refusing. It runs in the app."))


if __name__ == "__main__":
    unittest.main()
