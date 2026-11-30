#!/usr/bin/env python3
"""Generate THIRD_PARTY_NOTICES.txt: every third-party component a Journeyman release ships, with its
license text.

Sources, all read locally (no network):
  1. Rust crates linked into the app: `cargo metadata` for the release feature set, walked from the app
     crate along normal dependencies only. Build dependencies and proc-macro crates run at compile time
     and are not in the binary, so they are not listed. Target-specific dependencies are included for
     every desktop platform the direct build ships for (RELEASE_TARGETS), so one file serves the macOS,
     Windows and Linux bundles. Our own crates (the app,
     wincage) are not third-party and are left out; vendored path crates (prismpath-rs) are listed.
  2. npm packages in the frontend's production build: `package-lock.json` entries that are neither dev
     nor dev-optional, read from `node_modules/<name>/package.json`.
  3. Programs and models bundled with or downloaded by the app: `licenses/bundled.json` (the same list
     the copyleft gate, `scripts/license_gate.py`, checks).

License texts are the files each package ships (LICENSE*, LICENCE*, COPYING*, NOTICE*, UNLICENSE),
de-duplicated: identical texts are printed once with every component that uses them. A package that
ships no license file is listed with its declared SPDX expression and marked as such.

    python3 scripts/gen_notices.py            # write src-tauri/THIRD_PARTY_NOTICES.txt
    python3 scripts/gen_notices.py --check    # exit 1 if the committed file is stale (CI)

Run after changing dependencies. Needs the crate sources on disk (`cargo fetch`) and `npm ci`.
"""
import argparse
import hashlib
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
CARGO_TOML = os.path.join(APP, "src-tauri", "Cargo.toml")
OUT = os.path.join(APP, "src-tauri", "THIRD_PARTY_NOTICES.txt")
BUNDLED = os.path.join(APP, "licenses", "bundled.json")

# The features the direct release build passes to cargo (.github/workflows/release.yml). The notices
# must cover what that build links, so they are resolved with the same set.
RELEASE_FEATURES = ["prismpath"]
# The platforms the direct build ships for. Dependencies of other targets (Android, iOS) are not linked
# into any desktop bundle and are left out.
RELEASE_TARGETS = [
    "aarch64-apple-darwin",
    "x86_64-apple-darwin",
    "x86_64-pc-windows-msvc",
    "x86_64-unknown-linux-gnu",
    "aarch64-unknown-linux-gnu",
]
OUR_CRATES = {"app", "wincage"}
LICENSE_PREFIXES = ("license", "licence", "copying", "notice", "unlicense")


def license_files(directory):
    try:
        names = sorted(os.listdir(directory))
    except OSError:
        return []
    out = []
    for n in names:
        p = os.path.join(directory, n)
        if os.path.isfile(p) and n.lower().startswith(LICENSE_PREFIXES):
            out.append(p)
    return out


def read_text(path):
    with open(path, "rb") as f:
        return f.read().decode("utf-8", "replace").replace("\r\n", "\n").strip("\n")


def rust_components(features):
    cmd = ["cargo", "metadata", "--format-version", "1", "--locked", "--offline",
           "--manifest-path", CARGO_TOML, "--features", ",".join(features)]
    for target in RELEASE_TARGETS:
        cmd += ["--filter-platform", target]
    # UTF-8 named: Windows decodes a child's output as cp1252 by default, and a crate's metadata holding a byte
    # cp1252 cannot map (0x81) killed the reader thread there, so the release's notices check failed on Windows only.
    meta = json.loads(subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", check=True).stdout)
    packages = {p["id"]: p for p in meta["packages"]}
    nodes = {n["id"]: n for n in meta["resolve"]["nodes"]}
    root = next(p["id"] for p in meta["packages"] if p["name"] == "app" and p["source"] is None)

    def is_proc_macro(pkg):
        return any("proc-macro" in t["kind"] for t in pkg["targets"])

    seen, stack = set(), [root]
    while stack:
        pid = stack.pop()
        if pid in seen:
            continue
        seen.add(pid)
        for dep in nodes[pid]["deps"]:
            if not any(k["kind"] is None for k in dep["dep_kinds"]):
                continue  # dev- or build-only edge
            if is_proc_macro(packages[dep["pkg"]]):
                continue  # runs in the compiler, never linked
            stack.append(dep["pkg"])

    out = []
    for pid in seen:
        pkg = packages[pid]
        if pkg["name"] in OUR_CRATES and pkg["source"] is None:
            continue
        directory = os.path.dirname(pkg["manifest_path"])
        files = license_files(directory)
        if pkg.get("license_file"):
            lf = os.path.join(directory, pkg["license_file"])
            if os.path.isfile(lf) and lf not in files:
                files.append(lf)
        out.append({
            "kind": "crate",
            "name": pkg["name"],
            "version": pkg["version"],
            "license": pkg.get("license") or ("see license file" if files else "UNDECLARED"),
            "url": pkg.get("repository") or pkg.get("homepage") or "",
            "texts": [read_text(f) for f in files],
        })
    return sorted(out, key=lambda c: (c["name"], c["version"]))


def npm_components():
    lock = json.load(open(os.path.join(APP, "package-lock.json"), encoding="utf-8"))
    out = []
    for key, entry in lock.get("packages", {}).items():
        if not key or entry.get("dev") or entry.get("devOptional"):
            continue
        directory = os.path.join(APP, key)
        try:
            pj = json.load(open(os.path.join(directory, "package.json"), encoding="utf-8"))
        except OSError:
            raise SystemExit(f"[notices] {key} is in package-lock.json but not installed; run npm ci")
        lic = pj.get("license") or entry.get("license") or "UNDECLARED"
        if isinstance(lic, dict):
            lic = lic.get("type", "UNDECLARED")
        repo = pj.get("repository")
        url = repo.get("url", "") if isinstance(repo, dict) else (repo or pj.get("homepage", ""))
        out.append({
            "kind": "npm",
            "name": key.split("node_modules/")[-1],
            "version": pj.get("version", entry.get("version", "")),
            "license": lic,
            "url": url,
            "texts": [read_text(f) for f in license_files(directory)],
        })
    return sorted(out, key=lambda c: (c["name"], c["version"]))


def bundled_components():
    data = json.load(open(BUNDLED, encoding="utf-8"))
    out = []
    for b in data.get("bundled", []):
        # The upstream license files kept in licenses/texts/ (MIT and Apache-2.0 require the text, not only the name).
        texts = [read_text(os.path.join(APP, t)) for t in b.get("license_texts", [])]
        out.append({
            "kind": "bundled",
            "name": b["name"],
            "version": "",
            "license": b["license"],
            "url": b.get("source", ""),
            "texts": texts,
            "note": " ".join(n for n in (b.get("license_note", ""), b.get("exception", "")) if n),
        })
    return out


def render(features):
    crates, npm, bundled = rust_components(features), npm_components(), bundled_components()
    texts = {}  # sha -> (text, [labels])
    lines = [
        "THIRD-PARTY NOTICES FOR JOURNEYMAN",
        "",
        "Journeyman (c) 2026 Crystal Warden Supply Chain Labs LLC, doing business as Crystal Warden Labs, is licensed under",
        "the Apache License 2.0 (LICENSE).",
        "It includes the third-party components below, each under its own license. This file is generated by",
        "app/scripts/gen_notices.py from Cargo.lock (features: " + ", ".join(features) + "), package-lock.json",
        "and app/licenses/bundled.json. Do not edit it by hand.",
        "",
        f"{len(crates)} Rust crates, {len(npm)} npm packages, {len(bundled)} programs and models a build can include or download.",
        "",
    ]

    def section(title, comps):
        lines.extend(["=" * 100, title, "=" * 100, ""])
        for c in comps:
            label = f"{c['name']} {c['version']}".strip()
            refs = []
            for t in c["texts"]:
                sha = hashlib.sha256(t.encode()).hexdigest()
                texts.setdefault(sha, (t, []))[1].append(label)
                refs.append(sha[:12])
            line = f"{label}  |  {c['license']}"
            if c["url"]:
                line += f"  |  {c['url']}"
            lines.append(line)
            if refs:
                lines.append(f"    license text: {', '.join(refs)}")
            else:
                lines.append("    no license file in the package; the declared license applies")
            if c.get("note"):
                lines.append(f"    note: {c['note']}")
        lines.append("")

    section("RUST CRATES (linked into the app)", crates)
    section("NPM PACKAGES (in the app's frontend bundle)", npm)
    section("PROGRAMS AND MODELS (included in a build or downloaded on request)", bundled)
    lines.extend(["=" * 100, "LICENSE TEXTS", "=" * 100, ""])
    for sha, (text, users) in sorted(texts.items(), key=lambda kv: kv[1][1][0]):
        lines.append("-" * 100)
        lines.append(f"[{sha[:12]}] used by: {', '.join(sorted(set(users)))}")
        lines.append("-" * 100)
        lines.append(text)
        lines.append("")
    return "\n".join(lines).rstrip("\n") + "\n"


def main(argv):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--check", action="store_true", help="fail if the committed file is not up to date")
    ap.add_argument("--features", default=",".join(RELEASE_FEATURES), help="cargo features of the release build")
    ap.add_argument("--out", default=OUT)
    args = ap.parse_args(argv)
    body = render([f for f in args.features.split(",") if f])
    if args.check:
        try:
            current = open(args.out, encoding="utf-8").read()
        except OSError:
            current = ""
        if current != body:
            print(f"[notices] {os.path.relpath(args.out, APP)} is stale; run python3 scripts/gen_notices.py")
            return 1
        print(f"[notices] {os.path.relpath(args.out, APP)} is up to date")
        return 0
    with open(args.out, "w", encoding="utf-8", newline="\n") as f:
        f.write(body)
    print(f"[notices] wrote {os.path.relpath(args.out, APP)} ({len(body) // 1024} KB)")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
