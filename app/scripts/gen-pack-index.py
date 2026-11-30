#!/usr/bin/env python3
"""Regenerate app/public/packs/index.json — the runtime pack-discovery manifest.

The shell hardwires no pack; it discovers what is installed by fetching this file. It lists every
directory under public/packs/ that carries a manifest.json (id + the pack's declared name). Run it
after placing or removing a pack; place-pack.sh calls it automatically. Idempotent — the output is
exactly the set of packs present on disk, so a bare shell (no packs) gets an empty list and loads
into the empty-shell state.

    python3 scripts/gen-pack-index.py
"""
from __future__ import annotations

import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
PACKS = os.path.normpath(os.path.join(HERE, "..", "public", "packs"))


def valid_pack_id(pack_id: str) -> bool:
    """Mirrors `valid_pack_id` (src-tauri/src/workspace/fs.rs); scripts/pack_id_cases.json checks both."""
    return (isinstance(pack_id, str) and pack_id not in (".", "..")
            and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,63}", pack_id, flags=re.ASCII) is not None)


def main() -> int:
    packs = []
    if os.path.isdir(PACKS):
        for entry in sorted(os.listdir(PACKS)):
            manifest_path = os.path.join(PACKS, entry, "manifest.json")
            if not os.path.isfile(manifest_path):
                continue
            try:
                with open(manifest_path, encoding="utf-8") as f:
                    manifest = json.load(f)
            except Exception:
                manifest = {}

            # The loader fetches by directory; progress and the workspace key off manifest.id. The
            # installer writes the same entries (pack::install::pack_index_entry) and skips the same packs.
            if not valid_pack_id(entry) or manifest.get("id") != entry:
                print(f"[gen-pack-index] skipping {entry}: manifest id {manifest.get('id')!r} must equal the "
                      f"directory name and be a valid pack id", file=sys.stderr)
                continue

            name = manifest.get("name") or entry
            pack_info = {"id": entry, "name": name}

            if "version" in manifest and manifest["version"]:
                pack_info["version"] = str(manifest["version"])

            if "description" in manifest and manifest["description"]:
                pack_info["description"] = str(manifest["description"])

            counts = manifest.get("counts") if isinstance(manifest.get("counts"), dict) else {}
            if "lessons" in counts and isinstance(counts["lessons"], int):
                pack_info["lessons"] = counts["lessons"]

            if "chapters" in counts and isinstance(counts["chapters"], int):
                pack_info["chapters"] = counts["chapters"]
            else:
                corpus_rel = manifest.get("files", {}).get("corpus") if isinstance(manifest.get("files"), dict) else None
                if corpus_rel:
                    corpus_path = os.path.join(PACKS, entry, corpus_rel)
                    if os.path.isfile(corpus_path):
                        try:
                            with open(corpus_path, encoding="utf-8") as cf:
                                corpus_data = json.load(cf)
                                if isinstance(corpus_data, list):
                                    pack_info["chapters"] = len(corpus_data)
                        except Exception:
                            pass

            toolchain = manifest.get("toolchain")
            if isinstance(toolchain, dict) and "kind" in toolchain:
                pack_info["toolchain"] = str(toolchain["kind"])
            else:
                pack_info["toolchain"] = "none"
            sandbox = toolchain.get("sandbox") if isinstance(toolchain, dict) else None
            pack_info["sandbox"] = "host" if isinstance(sandbox, dict) and sandbox.get("mode") == "host" else "confined"

            packs.append(pack_info)
    os.makedirs(PACKS, exist_ok=True)
    out = os.path.join(PACKS, "index.json")
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"packs": packs}, f, indent=2)
        f.write("\n")
    print(f"[gen-pack-index] {len(packs)} pack(s): {', '.join(p['id'] for p in packs) or '(none)'} -> {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
