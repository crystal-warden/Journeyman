#!/usr/bin/env python3
"""The AI bills of materials in ai-compliance/ must match the app's own model catalog, and hold together.
Run: python3 scripts/release/test_ai_bom.py"""
import json
import os
import pathlib
import re
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import ai_bom as b  # noqa: E402

OUT = b.ROOT / b.OUT_DIR


def load(name):
    return json.loads((OUT / name).read_text(encoding="utf-8"))


class CommittedFilesMatchTheApp(unittest.TestCase):
    def test_check_passes(self):
        # The same check `python3 scripts/release/ai_bom.py --check` runs: the files are what the catalog produces.
        self.assertEqual(b.check(OUT), [], "run python3 scripts/release/ai_bom.py and commit ai-compliance/")

    def test_check_fails_on_drift(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = pathlib.Path(tmp)
            for name in (b.CDX_NAME, b.SPDX_NAME):
                shutil.copy(OUT / name, out / name)
            self.assertEqual(b.check(out), [])
            doc = json.loads((out / b.CDX_NAME).read_text(encoding="utf-8"))
            doc["components"][2]["hashes"][0]["content"] = "0" * 64
            (out / b.CDX_NAME).write_text(json.dumps(doc, indent=2) + "\n", encoding="utf-8")
            self.assertEqual(b.check(out), [b.CDX_NAME])
            (out / b.SPDX_NAME).unlink()
            self.assertEqual(sorted(b.check(out)), sorted([b.CDX_NAME, b.SPDX_NAME]))

    def test_the_date_is_kept_while_nothing_changes(self):
        texts = b.render(OUT)
        for name in (b.CDX_NAME, b.SPDX_NAME):
            self.assertEqual(texts[name], (OUT / name).read_text(encoding="utf-8"))


class CatalogIsRead(unittest.TestCase):
    def test_every_catalog_model_is_in_both_files_with_its_digest(self):
        catalog = b.read_catalog()
        self.assertGreaterEqual(len(catalog), 3)
        cdx = json.dumps(load(b.CDX_NAME))
        spdx = json.dumps(load(b.SPDX_NAME))
        for m in catalog:
            self.assertRegex(m["sha256"], r"^[0-9a-f]{64}$")
            self.assertIn(m["sha256"], cdx, m["id"])
            self.assertIn(m["sha256"], spdx, m["id"])
            self.assertIn(m["name"], cdx)
            self.assertIn(m["name"], spdx)

    def test_embedder_digests_and_revision_are_the_fetch_scripts(self):
        emb = b.read_embedder()
        cdx = json.dumps(load(b.CDX_NAME))
        for digest in emb["files"].values():
            self.assertIn(digest, cdx)
        self.assertIn(emb["revision"], cdx)
        self.assertIn(b.read_llama_tag(), cdx)

    def test_every_catalog_model_has_a_description(self):
        for m in b.read_catalog():
            self.assertIn(m["id"], b.MODEL_FACTS)

    def test_a_model_without_a_description_stops_the_generator(self):
        rust = (b.ROOT / "app/src-tauri/src/mentor/model.rs").read_text(encoding="utf-8")
        added = rust.replace('id: "qwen3-4b-instruct-2507-q4km"', 'id: "a-model-nobody-described"')
        catalog = b.read_catalog(added)
        with self.assertRaises(SystemExit):
            b.facts_for(next(m for m in catalog if m["id"] == "a-model-nobody-described"))

    def test_a_catalog_in_a_new_shape_stops_the_generator(self):
        rust = (b.ROOT / "app/src-tauri/src/mentor/model.rs").read_text(encoding="utf-8")
        with self.assertRaises(SystemExit):
            b.read_catalog(re.sub(r"^\s*sha256: .*\n", "", rust, count=1, flags=re.M))

    def test_licences_agree_with_the_notices(self):
        notices = json.loads((b.ROOT / "app/licenses/bundled.json").read_text(encoding="utf-8"))["bundled"]
        for m in b.read_catalog():
            repo = b.MODEL_FACTS[m["id"]]["upstream"].lower()
            hits = [e for e in notices if repo.split("/")[1] in e["source"].lower() or m["name"].split()[0].lower() in e["name"].lower()]
            self.assertTrue(hits, f"no notice entry for {m['name']}")
            self.assertEqual(hits[0]["license"], m["license"], m["name"])


class FilesHoldTogether(unittest.TestCase):
    def test_cyclonedx_references_resolve(self):
        doc = load(b.CDX_NAME)
        self.assertEqual(doc["specVersion"], "1.6")
        refs = {c["bom-ref"] for c in doc["components"]} | {doc["metadata"]["component"]["bom-ref"]}
        for dep in doc["dependencies"]:
            self.assertIn(dep["ref"], refs)
            for d in dep["dependsOn"]:
                self.assertIn(d, refs)
        models = [c for c in doc["components"] if c["type"] == "machine-learning-model"]
        self.assertEqual(len(models), len(b.read_catalog()) + 1)
        for c in models:
            self.assertIn("modelParameters", c["modelCard"])
            self.assertIn("considerations", c["modelCard"])
            self.assertTrue(c["purl"].startswith("pkg:huggingface/"))
            self.assertTrue(c["hashes"][0]["alg"] == "SHA-256")
        # Each mentor model depends on the runtime that serves it.
        runtime = next(c["bom-ref"] for c in doc["components"] if c["name"].startswith("llama.cpp"))
        for dep in doc["dependencies"]:
            if dep["ref"].startswith("model-") and dep["ref"] != "model-bge-small-en-v1.5":
                self.assertEqual(dep["dependsOn"], [runtime])

    def test_spdx_references_resolve(self):
        doc = load(b.SPDX_NAME)
        graph = doc["@graph"]
        ids = {e["spdxId"] for e in graph if "spdxId" in e}
        for e in graph:
            if e["type"] == "Relationship":
                self.assertIn(e["from"], ids)
                for t in e["to"]:
                    self.assertIn(t, ids)
            if e["type"] == "SpdxDocument":
                for i in e["element"] + e["rootElement"]:
                    self.assertIn(i, ids)
        ai = [e for e in graph if e["type"] == "ai_AIPackage"]
        self.assertEqual(len(ai), len(b.read_catalog()) + 1)
        for e in ai:
            self.assertRegex(e["verifiedUsing"][0]["hashValue"], r"^[0-9a-f]{64}$")
            self.assertIn(e["ai_safetyRiskAssessment"], ("serious", "high", "medium", "low"))

    def test_nothing_private_is_named(self):
        for name in (b.CDX_NAME, b.SPDX_NAME):
            text = (OUT / name).read_text(encoding="utf-8")
            self.assertNotRegex(text, r"journeyman-(internal|qa)|/home/|@[a-z0-9-]+\.(com|org)")


if __name__ == "__main__":
    unittest.main()
