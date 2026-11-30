#!/usr/bin/env python3
"""The offline watermark checker page (ai-compliance/checker/index.html) must give the same words, green count, score
and decision as the app's Rust detector for every text in ai-compliance/checker/vectors.json (written by the Rust test
in app/src-tauri/src/mentor/watermark.rs). Run: python3 scripts/release/test_watermark_checker.py"""
import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
CHECKER = os.path.join(ROOT, "ai-compliance", "checker")
PAGE = open(os.path.join(CHECKER, "index.html"), encoding="utf-8").read()
VECTORS = json.load(open(os.path.join(CHECKER, "vectors.json"), encoding="utf-8"))


def detector_source():
    m = re.search(r'<script id="detector">(.*?)</script>', PAGE, re.S)
    assert m, "no detector script in the page"
    return m.group(1)


HARNESS = """
const fs = require("fs");
const vectors = JSON.parse(fs.readFileSync(process.argv[2], "utf8")).vectors;
const rows = vectors.map(v => jmDetect(v.text));
// The constants the page uses.
process.stdout.write(JSON.stringify({ rows, minWords: JM_MIN_WORDS, threshold: JM_THRESHOLD, sha: jmSha256FirstByte(Array.from(Buffer.from("abc"))) }));
"""


@unittest.skipUnless(shutil.which("node"), "node is not installed")
class Checker(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with tempfile.TemporaryDirectory() as t:
            js = os.path.join(t, "run.js")
            with open(js, "w", encoding="utf-8") as f:
                f.write(detector_source() + HARNESS)
            out = subprocess.run(["node", js, os.path.join(CHECKER, "vectors.json")], capture_output=True, text=True, check=True)
        cls.result = json.loads(out.stdout)

    def test_the_constants_are_the_apps(self):
        self.assertEqual(self.result["minWords"], VECTORS["minWords"])
        self.assertEqual(self.result["threshold"], VECTORS["threshold"])

    def test_sha256_is_right(self):
        self.assertEqual(self.result["sha"], 0xBA)  # SHA-256("abc") begins ba7816bf

    def test_there_are_vectors_of_every_kind(self):
        self.assertGreaterEqual(len(VECTORS["vectors"]), 20)
        self.assertTrue(any(v["found"] for v in VECTORS["vectors"]))
        self.assertTrue(any(not v["found"] and v["words"] >= VECTORS["minWords"] for v in VECTORS["vectors"]))
        self.assertTrue(any(v["words"] < VECTORS["minWords"] for v in VECTORS["vectors"]))

    def test_every_vector_gives_the_same_answer(self):
        for want, got in zip(VECTORS["vectors"], self.result["rows"]):
            name = want["name"]
            self.assertEqual(got["words"], want["words"], name)
            self.assertEqual(got["green"], want["green"], name)
            self.assertAlmostEqual(got["z"], want["z"], places=6, msg=name)
            self.assertEqual(got["found"], want["found"], name)
            decision = "found" if want["found"] else ("short" if want["words"] < VECTORS["minWords"] else "none")
            self.assertEqual(got["decision"], decision, name)

    def test_the_page_makes_no_network_requests(self):
        for banned in ("http://", "https://", "fetch(", "XMLHttpRequest", "WebSocket", "<script src", "<link", "sendBeacon", "@import", "url("):
            self.assertNotIn(banned, PAGE, banned)


if __name__ == "__main__":
    unittest.main()
