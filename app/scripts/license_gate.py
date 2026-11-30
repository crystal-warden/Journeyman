#!/usr/bin/env python3
"""The licence gate, the one gate for what Journeyman ships.

Policy (narrowed 2026-11-27):

  * No GPL or AGPL in anything we ship.
  * No copyleft of any kind in our own code, packs, crates, npm packages or bundled binaries and models.
  * LGPL is allowed in exactly one place: unmodified system libraries inside the Linux AppImage, which carry their
    notices and have their source attached to the release (the release build makes those lists). Such a library is
    not a crate, an npm package or a `licenses/bundled.json` entry, so this gate fails on any LGPL crate, npm
    package or bundled.json entry, and no written exception can excuse one.

It checks everything that ships, in the app and in each pack:

  1. the Rust crates compiled into the app (`src-tauri/Cargo.lock`);
  2. the npm packages in the frontend's production build (`package-lock.json`, dev dependencies excluded);
  3. the binaries and models the app bundles, declared in `licenses/bundled.json`;
  4. our own code: the licence declared by `package.json`, `src-tauri/Cargo.toml` and the vendored crates;
  5. each content pack given with `--pack`: its declared third-party sources, every vendored crate in its
     toolchain, and a scan of the toolchain's binaries for libraries known to be copyleft (Berkeley DB 6
     and later is AGPL-3.0; GNU gdbm is GPL-3.0). The scan exists because a declaration can be wrong: the
     Python pack's interpreter once carried Berkeley DB 6.0.19 that no declaration mentioned.

The allow-list is `src-tauri/deny.toml`'s `[licenses].allow`, the same list CI's `cargo deny check` uses, plus the few
permissive licenses that only non-crate artifacts use. A license expression is evaluated as SPDX: `A OR B` passes
when either passes (we take the permissive choice), `A AND B` only when both do, `X WITH exception` as `X`.
Anything copyleft fails; anything unrecognized is listed for review and does not fail by itself. MPL-2.0 is on the
allow-list for unmodified third-party crates only, and every one is listed each run so it stays a visible choice.

  python3 scripts/license_gate.py
  python3 scripts/license_gate.py --pack ../pack-python/packs/python --pack ...
  python3 scripts/license_gate.py --offline     # do not ask crates.io for licenses missing locally
  python3 scripts/license_gate.py --app-dir DIR # check another app folder (the gate's own tests use this)

Exit 0 when nothing denied ships, 1 otherwise.
"""
import argparse
import glob
import json
import os
import re
import sys
import tomllib
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.dirname(HERE)
CACHE = os.path.join(APP, "licenses", "crate-license-cache.json")
BUNDLED = os.path.join(APP, "licenses", "bundled.json")

# Permissive licenses that appear only on non-crate artifacts (interpreters, models, C libraries).
EXTRA_ALLOW = {"PSF-2.0", "Python-2.0", "bzip2-1.0.6", "X11", "blessing", "curl", "Libpng", "IJG", "TCL", "OFL-1.1"}
COPYLEFT = re.compile(
    r"^(A?GPL|LGPL|SSPL|EUPL|OSL|CPAL|RPL|Sleepycat|CC-BY-SA|CC-BY-NC|CC-BY-ND|QPL|Watcom|NPL|CECILL(?!-B|-C))",
    re.I)
# Byte markers of copyleft libraries in compiled code. Conservative on purpose: each names a library
# whose presence alone is a finding. (GNU readline is not here: libedit, which is BSD, provides the same
# API names, so only a reviewer can tell them apart.)
# Weak, file level copyleft that the allow-list takes for an unmodified third-party crate. Listed on every run.
WEAK = re.compile(r"\bMPL-")
BINARY_MARKERS = {
    rb"Berkeley DB 6\.": "Berkeley DB 6.x (AGPL-3.0)",
    rb"Berkeley DB 1\dc": "Berkeley DB 12c and later (AGPL-3.0)",
    rb"GDBM version": "GNU gdbm (GPL-3.0)",
}


def configure(app_dir):
    """Point the gate at another app folder (the gate's own tests build a small one)."""
    global APP, CACHE, BUNDLED
    APP = os.path.abspath(app_dir)
    CACHE = os.path.join(APP, "licenses", "crate-license-cache.json")
    BUNDLED = os.path.join(APP, "licenses", "bundled.json")


def policy():
    deny = tomllib.load(open(os.path.join(APP, "src-tauri", "deny.toml"), "rb"))
    return set(deny["licenses"]["allow"]) | EXTRA_ALLOW


def tokens(expr):
    return re.findall(r"\(|\)|[^\s()]+", expr.replace("/", " OR "))


def verdict(expr, allow):
    """'allowed', 'denied', or 'review' for an SPDX expression."""
    toks = tokens(expr)
    pos = 0

    def atom():
        nonlocal pos
        t = toks[pos]
        pos += 1
        if t == "(":
            v = disj()
            pos += 1  # ')'
        else:
            lic = t
            if pos < len(toks) and toks[pos].upper() == "WITH":
                exc = toks[pos + 1]
                pos += 2
                if f"{lic} WITH {exc}" in allow:
                    return "allowed"
            v = "allowed" if lic in allow else ("denied" if COPYLEFT.match(lic) else "review")
        return v

    def conj():
        nonlocal pos
        vs = [atom()]
        while pos < len(toks) and toks[pos].upper() == "AND":
            pos += 1
            vs.append(atom())
        return "denied" if "denied" in vs else ("review" if "review" in vs else "allowed")

    def disj():
        nonlocal pos
        vs = [conj()]
        while pos < len(toks) and toks[pos].upper() == "OR":
            pos += 1
            vs.append(conj())
        return "allowed" if "allowed" in vs else ("review" if "review" in vs else "denied")

    if not toks:
        return "review"
    try:
        return disj()
    except IndexError:
        return "review"


# ------------------------------------------------------------------ sources of truth

def crate_license_local(name, version):
    for path in glob.glob(os.path.expanduser(f"~/.cargo/registry/src/*/{name}-{version}/Cargo.toml")):
        lic = tomllib.load(open(path, "rb")).get("package", {}).get("license")
        if isinstance(lic, str):
            return lic
    return None


def crate_license(name, version, cache, online):
    key = f"{name}@{version}"
    if key in cache:
        return cache[key]
    lic = crate_license_local(name, version)
    if lic is None and online:
        try:
            req = urllib.request.Request(f"https://crates.io/api/v1/crates/{name}/{version}",
                                         headers={"User-Agent": "journeyman-license-gate"})
            with urllib.request.urlopen(req, timeout=20) as r:
                lic = json.load(r)["version"].get("license")
        except Exception:
            lic = None
    if lic:
        cache[key] = lic
    return lic


def app_crates(cache, online):
    lock = tomllib.load(open(os.path.join(APP, "src-tauri", "Cargo.lock"), "rb"))
    for p in lock.get("package", []):
        if p.get("source", "").startswith("registry+"):
            yield f"crate {p['name']} {p['version']}", crate_license(p["name"], p["version"], cache, online)


def npm_production():
    lock = json.load(open(os.path.join(APP, "package-lock.json")))
    for path, meta in lock.get("packages", {}).items():
        if path.startswith("node_modules/") and not meta.get("dev") and not meta.get("devOptional"):
            yield f"npm {path[len('node_modules/'):]} {meta.get('version', '')}", meta.get("license")


def bundled():
    data = json.load(open(BUNDLED))
    for item in data["bundled"]:
        present = any(glob.glob(os.path.join(APP, g)) for g in item["paths"])
        yield item, present


def own_code():
    """The licence our own code declares: the app's package.json and Cargo.toml, and each vendored crate."""
    pkg = os.path.join(APP, "package.json")
    if os.path.exists(pkg):
        yield "own code package.json", json.load(open(pkg)).get("license")
    cargo = os.path.join(APP, "src-tauri", "Cargo.toml")
    if os.path.exists(cargo):
        yield "own code src-tauri/Cargo.toml", tomllib.load(open(cargo, "rb")).get("package", {}).get("license")
    for vendored in sorted(glob.glob(os.path.join(APP, "src-tauri", "vendor", "*", "Cargo.toml"))):
        name = os.path.basename(os.path.dirname(vendored))
        yield f"own code vendor/{name}", tomllib.load(open(vendored, "rb")).get("package", {}).get("license")


def pack_items(pack, cache, online):
    manifest = json.load(open(os.path.join(pack, "manifest.json")))
    for name, tp in (manifest.get("third_party") or {}).items():
        yield f"pack third_party {name}", tp.get("license")
    for cargo in glob.glob(os.path.join(pack, "toolchain", "vendor", "*", "Cargo.toml")):
        try:
            pkg = tomllib.load(open(cargo, "rb")).get("package", {})
        except Exception:
            yield f"vendored {os.path.basename(os.path.dirname(cargo))}", None
            continue
        lic = pkg.get("license")
        if not isinstance(lic, str):
            lic = crate_license(pkg.get("name", "?"), pkg.get("version", "?"), cache, online)
        yield f"vendored crate {pkg.get('name')} {pkg.get('version')}", lic


def scan_binaries(root):
    """Files under `root` whose bytes carry a copyleft library's marker. Executables and libraries only."""
    hits = []
    for dirpath, _, files in os.walk(root):
        for f in files:
            path = os.path.join(dirpath, f)
            try:
                if os.path.islink(path) or os.path.getsize(path) < 1024:
                    continue
                with open(path, "rb") as fh:
                    head = fh.read(4)
                    if head not in (b"\x7fELF", b"\xcf\xfa\xed\xfe", b"\xca\xfe\xba\xbe") and head[:2] != b"MZ":
                        continue
                    data = head + fh.read()
            except OSError:
                continue
            for marker, what in BINARY_MARKERS.items():
                if re.search(marker, data):
                    hits.append((os.path.relpath(path, root), what))
    return hits


# ------------------------------------------------------------------ the gate

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--pack", action="append", default=[], help="a pack directory (packs/<id>) to check")
    ap.add_argument("--offline", action="store_true", help="do not ask crates.io for missing licenses")
    ap.add_argument("--app-dir", help="the app folder to check (default: this one)")
    args = ap.parse_args()
    if args.app_dir:
        configure(args.app_dir)
    allow = policy()
    cache = json.load(open(CACHE)) if os.path.exists(CACHE) else {}
    denied, review, weak, counted = [], [], [], 0

    def judge(label, lic):
        nonlocal counted
        counted += 1
        v = verdict(lic, allow) if lic else "review"
        if v == "denied":
            denied.append(f"{label}: {lic}")
        elif v == "review":
            review.append(f"{label}: {lic or 'license unknown'}")
        elif lic and WEAK.search(lic) and label.startswith("crate "):
            weak.append(f"{label}: {lic}")

    for label, lic in app_crates(cache, not args.offline):
        judge(label, lic)
    for label, lic in npm_production():
        judge(label, lic)
    for label, lic in own_code():
        judge(label, lic)
    # No exception excuses a bundled entry: an `exception` key is ignored, so an LGPL, GPL or AGPL entry always fails.
    for item, present in bundled():
        judge(f"bundled {item['name']}{'' if present else ' (not present in this checkout)'}", item["license"])
    for pack in args.pack:
        for label, lic in pack_items(pack, cache, not args.offline):
            judge(f"{os.path.basename(os.path.normpath(pack))}: {label}", lic)
        tc = os.path.join(pack, "toolchain")
        if os.path.isdir(tc):
            for rel, what in scan_binaries(tc):
                denied.append(f"{os.path.basename(os.path.normpath(pack))}: toolchain/{rel} contains {what}")

    os.makedirs(os.path.dirname(CACHE), exist_ok=True)
    json.dump(dict(sorted(cache.items())), open(CACHE, "w"), indent=1)
    open(CACHE, "a").write("\n")

    print(f"[license-gate] checked {counted} components; policy = deny.toml allow-list + {sorted(EXTRA_ALLOW)}")
    for title, items in (("WEAK COPYLEFT allowed (MPL-2.0, unmodified third-party crates)", weak),
                         ("REVIEW (license not recognized; does not fail the gate)", review),
                         ("DENIED (copyleft in something we ship; LGPL is allowed only as unmodified system libraries in the AppImage)", denied)):
        if items:
            print(f"\n{title}: {len(items)}")
            for line in items[:60]:
                print(f"  - {line}")
            if len(items) > 60:
                print(f"  ... and {len(items) - 60} more")
    if denied:
        print("\n[license-gate] FAIL: copyleft would ship.")
        sys.exit(1)
    print("\n[license-gate] PASS: nothing denied ships" + (" (see the weak copyleft listed above)." if weak else "."))


if __name__ == "__main__":
    main()
