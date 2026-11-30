#!/usr/bin/env python3
"""The licences of what the AppImage bundler copies in, from the build machine's own package database.

An AppImage carries the system libraries the app loads (WebKitGTK, GTK, GLib and the rest, many of them LGPL), copied
from the build machine by linuxdeploy. Nothing in Cargo.lock or package-lock.json names them, so THIRD_PARTY_NOTICES.txt
cannot. This finds each one where it came from and asks the package database what it is.

  python3 scripts/release/appimage_notices.py scan <AppImage or AppDir> --own-bin src-tauri/bin --out <folder> [--prefix P]
  python3 scripts/release/appimage_notices.py check <AppImage> --expect <folder>/<prefix>appimage-libraries.json

`scan` lists every ELF file inside (shared libraries and the helper programs WebKitGTK runs), and sorts each into
  - Journeyman's own files: the app, the llama.cpp server and its libraries (also matched by name in --own-bin, where
    linuxdeploy copies them from), and the bundled Python toolchain. THIRD_PARTY_NOTICES.txt covers these.
  - the AppImage's own launcher (AppRun), which Tauri takes from the AppImage project (MIT).
  - everything else, which must be a file of an installed Debian or Ubuntu package: `dpkg -S` names the package,
    `dpkg-query` its exact version and source package, and /usr/share/doc/<package>/copyright its licence.
It writes
  <prefix>appimage-notices.txt   each package with its files, version and licences, then every copyright file in full,
                                 then every /usr/share/common-licenses text a copyright file points to
  <prefix>appimage-sources.txt   for each LGPL or GPL package, the exact source package and version, and where to get
                                 that source (Launchpad on Ubuntu, snapshot.debian.org on Debian)
  <prefix>appimage-libraries.json  the list itself, for `check`
and exits 1, naming each file, when any file has no package or no licence. A release with such a file stops there.

`check` extracts the final AppImage and confirms that it carries the notices file (at NOTICE_PATH) and that its set of
ELF files is the one the notices were written for, so a second bundling pass cannot add a library without a notice.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

# Where the notices go inside the AppImage (tauri's bundle.linux.appimage.files), relative to the AppDir root.
NOTICE_PATH = "usr/share/doc/journeyman/APPIMAGE_THIRD_PARTY_NOTICES.txt"
# The resource folder Tauri gives the app inside the AppDir (productName), and what covers each part of it.
OWN = [
    ("usr/bin/journeyman", "Journeyman itself, Apache-2.0"),
    ("usr/bin/llama-server", "llama.cpp server, MIT, in THIRD_PARTY_NOTICES.txt"),
    ("usr/lib/Journeyman/bin/", "llama.cpp and ggml, MIT, in THIRD_PARTY_NOTICES.txt"),
    ("usr/lib/Journeyman/toolchains/python/", "the Python toolchain (CPython, PSF-2.0, and what python-build-standalone "
                                              "builds in), in its SBOM and THIRD_PARTY_NOTICES.txt"),
]
# The launcher Tauri puts at the AppImage's root: AppImageKit's AppRun (MIT), which linuxdeploy-plugin-gtk wraps in a
# shell script named AppRun.
# What the AppImage leaves out, with everything that only these files needed (prune works it out from DT_NEEDED):
#  - the TIFF image loader, and with it libtiff and libjbig (JBIG-KIT is GPL-2+ only). The app shows no TIFF image.
#  - GTK's libcanberra module (event sounds on GTK's own widgets), and with it libcanberra and libltdl. Debian's
#    copyright file for libltdl7 says GPL-2+ for every file, so it cannot ship (2026-11-27).
EXCLUDE = [
    "usr/lib/gdk-pixbuf-2.0/2.10.0/loaders/libpixbufloader-tiff.so",
    "usr/lib/gtk-3.0/modules/libcanberra-gtk3-module.so",
]
LOADERS_CACHE = "usr/lib/gdk-pixbuf-2.0/2.10.0/loaders.cache"
KNOWN = {"AppRun.wrapped": "the AppImage launcher, AppImageKit's AppRun, MIT",
         "AppRun": "the AppImage launcher, AppImageKit's AppRun, MIT"}
COPYLEFT = re.compile(r"\b(L?GPL|AGPL)", re.I)
# Licence names searched for in a copyright file that is not machine readable.
KEYWORDS = [("LGPL", r"Lesser General Public|LGPL"), ("GPL", r"(?<!Lesser )General Public License|\bGPL"),
            ("MPL", r"Mozilla Public License|\bMPL"), ("MIT", r"\bMIT\b|Permission is hereby granted, free of charge"),
            ("BSD", r"\bBSD\b|Redistribution and use in source and binary forms"), ("Apache", r"Apache License"),
            ("X11", r"Permission to use, copy, modify, (?:and )?distribute"),
            ("Zlib", r"zlib License|\bZlib\b"), ("ISC", r"\bISC\b"), ("public-domain", r"public domain")]


def is_elf(path: str) -> bool:
    try:
        with open(path, "rb") as f:
            return f.read(4) == b"\x7fELF"
    except OSError:
        return False


def extract(appimage: str, into: str) -> str:
    """The AppDir of an AppImage (extracted into `into`), or the folder itself when it already is one."""
    if os.path.isdir(appimage):
        return appimage
    r = subprocess.run([os.path.abspath(appimage), "--appimage-extract"], cwd=into, capture_output=True, text=True)
    root = os.path.join(into, "squashfs-root")
    if r.returncode != 0 or not os.path.isdir(root):
        raise SystemExit(f"[appimage-notices] could not extract {appimage}: {r.stderr.strip()[-400:]}")
    return root


def elf_files(root: str) -> list[str]:
    out = []
    for d, _dirs, files in os.walk(root):
        for n in files:
            p = os.path.join(d, n)
            if not os.path.islink(p) and is_elf(p):
                out.append(os.path.relpath(p, root).replace(os.sep, "/"))
    return sorted(out)


def needed(path: str) -> list[str]:
    out = subprocess.run(["readelf", "-d", path], capture_output=True, text=True).stdout
    return re.findall(r"\(NEEDED\).*\[(.+?)\]", out)


def prune(root: str, exclude: list[str] = EXCLUDE) -> list[str]:
    """Remove `exclude` and every library that only removed files needed; return what was removed.

    A library goes only when something needed it before and every file that needed it is gone, so a library that is
    loaded by name at run time (a module, a loader) and needed by nothing is never removed by this rule."""
    files = elf_files(root)
    needs = {f: needed(os.path.join(root, f)) for f in files}
    by_name: dict[str, list[str]] = {}
    for f in files:
        by_name.setdefault(os.path.basename(f), []).append(f)
    removed = {x for x in exclude if x in needs}
    while True:
        more = set()
        for name, paths in by_name.items():
            users = [f for f, n in needs.items() if name in n]
            if users and all(u in removed for u in users):
                more.update(p for p in paths if p not in removed)
        if not more:
            break
        removed |= more
    names = {os.path.basename(x) for x in removed}
    for x in sorted(removed):
        os.remove(os.path.join(root, x))
    # Links to what was removed go too (libtiff.so.6 -> libtiff.so.6.0.1 and the like).
    for d, _dirs, fs in os.walk(root):
        for n in fs:
            p = os.path.join(d, n)
            if os.path.islink(p) and not os.path.exists(p):
                os.remove(p)
    cache = os.path.join(root, LOADERS_CACHE)
    if os.path.isfile(cache):
        # The cache is blocks separated by a blank line, each starting with its loader's file name in quotes. Dropping
        # a removed loader's block is what gdk-pixbuf-query-loaders writes for the loaders that are left.
        def loader(block: str) -> str | None:
            first = next((x for x in block.splitlines() if x.startswith('"')), None)
            return first.strip('"') if first else None

        blocks = open(cache, encoding="utf-8").read().split("\n\n")
        kept = [b for b in blocks if loader(b) not in names]
        with open(cache, "w", encoding="utf-8") as f:
            f.write("\n\n".join(kept))
    return sorted(removed)


def loaders_listed(root: str) -> list[str]:
    """The loader files the gdk-pixbuf cache lists."""
    cache = os.path.join(root, LOADERS_CACHE)
    if not os.path.isfile(cache):
        return []
    return re.findall(r'^"([^"]+\.so)"$', open(cache, encoding="utf-8").read(), re.M)


def repack(appimage: str, root: str) -> None:
    """Write `root` back into `appimage`: the same runtime, a new squashfs in the same compression and block size."""
    offset = int(subprocess.run([os.path.abspath(appimage), "--appimage-offset"], capture_output=True, text=True,
                                check=True).stdout.strip())
    with open(appimage, "rb") as f:
        runtime = f.read(offset)
    with tempfile.TemporaryDirectory() as tmp:
        fs = os.path.join(tmp, "fs.squashfs")
        r = subprocess.run(["mksquashfs", root, fs, "-root-owned", "-noappend", "-comp", "zstd", "-b", "131072",
                            "-quiet", "-no-progress"], capture_output=True, text=True)
        if r.returncode != 0:
            raise SystemExit(f"[appimage-notices] mksquashfs failed (is squashfs-tools installed?): {r.stderr.strip()[-400:]}")
        new = appimage + ".new"
        with open(new, "wb") as out, open(fs, "rb") as body:
            out.write(runtime)
            shutil.copyfileobj(body, out, 1 << 20)
        os.chmod(new, 0o755)
        os.replace(new, appimage)


def finish(appimage: str, own_bin: str | None, out: str, prefix: str) -> int:
    """Leave out EXCLUDE, write the notices, put them inside, repack the AppImage and check it."""
    with tempfile.TemporaryDirectory() as tmp:
        root = extract(appimage, tmp)
        removed = prune(root)
        for x in removed:
            print(f"[appimage-notices] left out {x}")
        missing = [n for n in loaders_listed(root)
                   if not os.path.isfile(os.path.join(root, os.path.dirname(LOADERS_CACHE), "loaders", n))]
        if missing:
            print(f"::error::the gdk-pixbuf loaders cache lists loaders that are not inside: {missing}")
            return 1
        rc = scan_root(root, own_bin, out, prefix)
        if rc:
            return rc
        # linuxdeploy copies each deployed library's /usr/share/doc/<package>; a package none of whose files is left keeps
        # no folder there. Only packages that owned a removed file are considered.
        kept = {k.split(":")[0] for k in json.load(open(os.path.join(out, f"{prefix}appimage-libraries.json")))["packages"]}
        ld, index = ldconfig_paths(), host_index()
        gone = set()
        for rel in removed:
            for c in host_candidates(rel, ld, index):
                pkg = owner(c)
                if pkg:
                    gone.add(pkg.split(":")[0])
                    break
        for pkg in sorted(gone - kept):
            d = os.path.join(root, "usr", "share", "doc", pkg)
            if os.path.isdir(d):
                shutil.rmtree(d)
                print(f"[appimage-notices] left out usr/share/doc/{pkg}")
        dest = os.path.join(root, NOTICE_PATH)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        shutil.copyfile(os.path.join(out, f"{prefix}appimage-notices.txt"), dest)
        repack(appimage, root)
    return check(appimage, os.path.join(out, f"{prefix}appimage-libraries.json"))


def run(args: list[str]) -> str | None:
    r = subprocess.run(args, capture_output=True, text=True)
    return r.stdout if r.returncode == 0 else None


def ldconfig_paths() -> dict[str, list[str]]:
    paths: dict[str, list[str]] = {}
    for line in (run(["ldconfig", "-p"]) or run(["/sbin/ldconfig", "-p"]) or "").splitlines():
        m = re.match(r"\s*(\S+) \(.*\) => (\S+)$", line)
        if m:
            paths.setdefault(m.group(1), []).append(m.group(2))
    return paths


def owner(path: str) -> str | None:
    """The package that owns `path`, trying the merged /usr form both ways."""
    tries = [path, os.path.realpath(path)]
    for p in list(tries):
        if p.startswith("/usr/lib/"):
            tries.append(p[len("/usr"):])
        elif p.startswith("/lib/"):
            tries.append("/usr" + p)
    for p in tries:
        out = run(["dpkg", "-S", p])
        if out:
            # "libgtk-3-0t64:arm64: /usr/lib/..." or "libfoo: /usr/lib/...", and a diversion line may come first
            for line in out.splitlines():
                if not line.startswith("diversion"):
                    return line.split(": ", 1)[0]
    return None


def host_index() -> dict[str, list[str]]:
    """Every file under /usr/lib and /lib by name, once (an installed Journeyman's own folder left out)."""
    index: dict[str, list[str]] = {}
    for top in ("/usr/lib", "/lib"):
        if os.path.islink(top):
            continue
        for d, dirs, files in os.walk(top):
            dirs[:] = [x for x in dirs if x not in ("Journeyman", "journeyman")]
            for n in files:
                index.setdefault(n, []).append(os.path.join(d, n))
    return index


def host_candidates(rel: str, ld: dict[str, list[str]], index: dict[str, list[str]]) -> list[str]:
    """Where on this machine linuxdeploy can have copied `rel` from: the same path, then the loader's cache, then by name."""
    base = os.path.basename(rel)
    found = []
    for c in ["/" + rel, *ld.get(base, []), *index.get(base, [])]:
        if os.path.isfile(c) and c not in found:
            found.append(c)
    return found


def package_info(pkg: str) -> dict:
    fmt = "${Package}\t${Version}\t${source:Package}\t${source:Version}\t${Architecture}"
    out = run(["dpkg-query", "-W", "-f", fmt, pkg]) or ""
    parts = out.split("\t")
    if len(parts) != 5:
        return {"package": pkg}
    return {"package": parts[0], "version": parts[1], "source": parts[2], "source_version": parts[3], "arch": parts[4]}


def licences_of(copyright_text: str) -> list[str]:
    """The licences a copyright file names for what is built from the source: each DEP-5 `Files:` paragraph's License,
    leaving out paragraphs about Debian's own packaging (`Files: debian/*`), which is not in the binary. A file that is
    not machine readable is read for the licences its text names."""
    found: list[str] = []
    dep5 = bool(re.match(r"Format:\s*\S*copyright-format", copyright_text))
    if dep5:
        for para in re.split(r"\n\s*\n", copyright_text):
            files = re.search(r"^Files:\s*(.+(?:\n[ \t].+)*)", para, re.M)
            lic = re.search(r"^License:\s*(.+)$", para, re.M)
            if not files or not lic:
                continue
            patterns = files.group(1).split()
            if patterns and all(x.startswith("debian/") for x in patterns):
                continue
            for part in re.split(r"\s+or\s+|\s+and\s+|\s*,\s*", lic.group(1).strip()):
                part = part.strip()
                if part and part not in found:
                    found.append(part)
    if not found:
        for name, pattern in KEYWORDS:
            if re.search(pattern, copyright_text):
                found.append(name)
    return found


GPL_FAMILY = re.compile(r"^(A?GPL|GPL)", re.I)


# Licences for documentation and artwork, never for a library's code: they do not count as an alternative to the GPL.
DOC_ONLY = re.compile(r"^(GFDL|CC-BY|FDL)", re.I)


def gpl_only(licences: list[str]) -> bool:
    """Every code licence named is the GPL or AGPL (with or without an exception), with no LGPL or permissive one."""
    code = [x for x in licences if not DOC_ONLY.match(x)]
    return bool(code) and all(GPL_FAMILY.match(x) and not x.upper().startswith("LGPL") for x in code)


def common_licences(copyright_text: str) -> list[str]:
    names = re.findall(r"/usr/share/common-licenses/([A-Za-z0-9.+_-]+)", copyright_text)
    return sorted({n.rstrip(".") for n in names if n.rstrip(".")})


COMMON_LICENSES = "/usr/share/common-licenses"


def common_licence_path(name: str, root: str = COMMON_LICENSES) -> str | None:
    """The file holding the text a copyright file names as /usr/share/common-licenses/<name>, or None. Some packages
    write GPL-2.0 or GPL-3.0 where Debian and Ubuntu ship the same texts as GPL-2 and GPL-3, so a missing name that ends
    in .0 falls back to the name without it."""
    path = os.path.join(root, name)
    if os.path.isfile(path):
        return path
    if name.endswith(".0"):
        short = os.path.join(root, name[:-2])
        if os.path.isfile(short):
            return short
    return None


def doc_dir(pkg: str) -> str:
    name = pkg.split(":")[0]
    return os.path.join("/usr/share/doc", name)


def source_url(distro: str, source: str, version: str) -> str:
    if distro == "ubuntu":
        return f"https://launchpad.net/ubuntu/+source/{source}/{version}"
    return f"https://snapshot.debian.org/package/{source}/{version}/"


def distro_name() -> str:
    try:
        text = open("/etc/os-release", encoding="utf-8").read()
    except OSError:
        return "unknown"
    m = re.search(r'^PRETTY_NAME="?([^"\n]+)"?', text, re.M)
    return m.group(1) if m else "unknown"


def distro_id() -> str:
    try:
        text = open("/etc/os-release", encoding="utf-8").read()
    except OSError:
        return "debian"
    m = re.search(r'^ID="?([a-z]+)"?', text, re.M)
    return m.group(1) if m else "debian"


def classify(root: str, own_bin: str | None) -> tuple[list[dict], list[str]]:
    ld = ldconfig_paths()
    index = host_index()
    own_names = set(os.listdir(own_bin)) if own_bin and os.path.isdir(own_bin) else set()
    files = elf_files(root)
    # linuxdeploy also copies into usr/lib the libraries the app's own programs load from its own folders (the Python
    # toolchain's Tcl/Tk for _tkinter, llama.cpp's libraries): a file of the same name inside Journeyman's own folders.
    own_files = {}
    for rel in files:
        for prefix, why in OWN:
            if prefix.endswith("/") and rel.startswith(prefix):
                own_files.setdefault(os.path.basename(rel), (rel, why))
    entries, problems = [], []
    for rel in files:
        base = os.path.basename(rel)
        own = next((why for prefix, why in OWN if rel == prefix or (prefix.endswith("/") and rel.startswith(prefix))), None)
        if own is None and base in own_names:
            own = "llama.cpp and ggml, MIT, in THIRD_PARTY_NOTICES.txt (copied by linuxdeploy from src-tauri/bin)"
        if own is None and base in own_files and own_files[base][0] != rel:
            own = f"a copy of {own_files[base][0]}: {own_files[base][1]}"
        if own is None and base in KNOWN:
            own = KNOWN[base]
        if own:
            entries.append({"file": rel, "kind": "journeyman", "covered_by": own})
            continue
        pkg = None
        for c in host_candidates(rel, ld, index):
            pkg = owner(c)
            if pkg:
                break
        if not pkg:
            problems.append(f"{rel}: no installed package owns a file of that name on this machine")
            entries.append({"file": rel, "kind": "unknown"})
            continue
        entries.append({"file": rel, "kind": "package", "package": pkg})
    return entries, problems


def scan(target: str, own_bin: str | None, out: str, prefix: str) -> int:
    with tempfile.TemporaryDirectory() as tmp:
        return scan_root(extract(target, tmp), own_bin, out, prefix)


def scan_root(root: str, own_bin: str | None, out: str, prefix: str) -> int:
    os.makedirs(out, exist_ok=True)
    entries, problems = classify(root, own_bin)
    distro = distro_id()
    packages: dict[str, dict] = {}
    for e in entries:
        if e["kind"] != "package":
            continue
        p = packages.setdefault(e["package"], {"files": []})
        p["files"].append(e["file"])
    common: set[str] = set()
    for pkg, p in packages.items():
        p.update(package_info(pkg))
        path = os.path.join(doc_dir(pkg), "copyright")
        if not os.path.isfile(path):
            problems.append(f"{pkg}: no {path}, so the licence of {', '.join(p['files'])} is unknown")
            p["licences"] = []
            continue
        text = open(path, encoding="utf-8", errors="replace").read()
        p["copyright"] = text
        p["copyright_sha256"] = hashlib.sha256(text.encode()).hexdigest()
        p["licences"] = licences_of(text)
        if not p["licences"]:
            problems.append(f"{pkg}: {path} names no licence, so the licence of {', '.join(p['files'])} is unknown")
        elif gpl_only(p["licences"]):
            problems.append(f"{pkg}: {path} gives only {', '.join(p['licences'])}, with no LGPL or permissive alternative: "
                            f"{', '.join(p['files'])} cannot ship with Journeyman (leave it out, see EXCLUDE)")
        common.update(common_licences(text))
        if "version" not in p:
            problems.append(f"{pkg}: dpkg-query does not know its version")

    notices = [
        "Journeyman AppImage: the system libraries it carries",
        "",
        "The AppImage bundles these files from the build machine's Debian or Ubuntu packages. Each package is listed",
        "with its exact version, its licences and the files taken from it. The full copyright file of each package",
        "follows, then the full text of every licence those files refer to. Source for the LGPL and GPL packages is",
        f"listed in {prefix}appimage-sources.txt, attached to the same release.",
        f"Built on: {distro_name()}",
        "",
        "These are Journeyman's own files, covered by THIRD_PARTY_NOTICES.txt, and the AppImage launcher:",
    ]
    for e in entries:
        if e["kind"] == "journeyman":
            notices.append(f"  {e['file']}  ({e['covered_by']})")
    notices.append("")
    for pkg in sorted(packages):
        p = packages[pkg]
        notices.append(f"{p.get('package', pkg)} {p.get('version', '?')} (source {p.get('source', '?')} "
                       f"{p.get('source_version', '?')})  licences: {', '.join(p['licences']) or 'NONE FOUND'}")
        for f in p["files"]:
            notices.append(f"  {f}")
    notices += ["", "=" * 100, "Copyright files", "=" * 100]
    for pkg in sorted(packages):
        p = packages[pkg]
        if "copyright" in p:
            notices += ["", "-" * 100, f"{p.get('package', pkg)} {p.get('version', '?')}: {doc_dir(pkg)}/copyright",
                        "-" * 100, p["copyright"].rstrip()]
    notices += ["", "=" * 100, "Licence texts referred to above (/usr/share/common-licenses)", "=" * 100]
    for name in sorted(common):
        path = common_licence_path(name)
        if path is None:
            problems.append(f"a copyright file refers to {os.path.join(COMMON_LICENSES, name)}, which is not on this machine")
            continue
        title = name if os.path.basename(path) == name else f"{name} (the text of {path})"
        notices += ["", "-" * 100, title, "-" * 100, open(path, encoding="utf-8", errors="replace").read().rstrip()]

    sources = [
        "Journeyman AppImage: source for its LGPL and GPL libraries",
        "",
        "Each line names a source package, the exact version the AppImage carries a build of, and where that",
        "source is published. A release build attaches every one of these sources to the release",
        "(scripts/release/appimage_sources.py), and this list then names the archive that holds each.",
        "",
    ]
    for pkg in sorted(packages):
        p = packages[pkg]
        if any(COPYLEFT.search(x) for x in p["licences"]) and "source" in p:
            sources.append(f"{p['source']} {p['source_version']}  (binary package {p['package']} {p['version']}, "
                           f"{', '.join(x for x in p['licences'] if COPYLEFT.search(x))})")
            sources.append(f"  {source_url(distro, p['source'], p['source_version'])}")

    with open(os.path.join(out, f"{prefix}appimage-notices.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(notices) + "\n")
    with open(os.path.join(out, f"{prefix}appimage-sources.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(sources) + "\n")
    listing = {"files": [e["file"] for e in entries],
               "packages": {k: {x: v[x] for x in ("version", "source", "source_version", "licences", "files") if x in v}
                            for k, v in packages.items()}}
    with open(os.path.join(out, f"{prefix}appimage-libraries.json"), "w", encoding="utf-8") as f:
        json.dump(listing, f, indent=2, sort_keys=True)
        f.write("\n")
    own = sum(1 for e in entries if e["kind"] == "journeyman")
    print(f"[appimage-notices] {len(entries)} ELF files: {own} Journeyman's own, the rest from {len(packages)} packages")
    for p in problems:
        print(f"::error::{p}")
    return 1 if problems else 0


def check(appimage: str, expect: str) -> int:
    want = json.load(open(expect, encoding="utf-8"))["files"]
    with tempfile.TemporaryDirectory() as tmp:
        root = extract(appimage, tmp)
        problems = []
        if not os.path.isfile(os.path.join(root, NOTICE_PATH)):
            problems.append(f"{appimage} carries no {NOTICE_PATH}")
        have = elf_files(root)
    added = sorted(set(have) - set(want))
    removed = sorted(set(want) - set(have))
    if added:
        problems.append(f"files with no notice: {added}")
    if removed:
        problems.append(f"files the notices list that are no longer inside: {removed}")
    for p in problems:
        print(f"::error::{p}")
    print(f"[appimage-notices] {appimage}: " + ("FAILED" if problems else f"carries its notices and the {len(have)} ELF files they cover"))
    return 1 if problems else 0


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("scan")
    s.add_argument("target", help="the built AppImage, or its AppDir")
    s.add_argument("--own-bin", help="src-tauri/bin, whose libraries linuxdeploy also copies into usr/lib")
    s.add_argument("--out", required=True)
    s.add_argument("--prefix", default="", help="a file name prefix (journeyman-<target>-)")
    fi = sub.add_parser("finish", help="prune, scan, put the notices inside, repack and check (what a build runs)")
    fi.add_argument("appimage")
    fi.add_argument("--own-bin")
    fi.add_argument("--out", required=True)
    fi.add_argument("--prefix", default="")
    c = sub.add_parser("check")
    c.add_argument("appimage")
    c.add_argument("--expect", required=True)
    args = ap.parse_args(argv)
    if args.cmd == "scan":
        return scan(args.target, args.own_bin, args.out, args.prefix)
    if args.cmd == "finish":
        return finish(args.appimage, args.own_bin, args.out, args.prefix)
    return check(args.appimage, args.expect)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
