#!/usr/bin/env python3
"""Fetch the exact source of every LGPL or GPL library the AppImage carries, verified, for the release to attach.

  python3 scripts/release/appimage_sources.py fetch <prefix>appimage-libraries.json --out <folder> [--prefix P]
          [--only src1,src2] [--max-bytes N]
  python3 scripts/release/appimage_sources.py estimate <prefix>appimage-libraries.json

The library list is the one appimage_notices.py wrote: each package with its source package, its exact source version
and its licences. For each source package with an LGPL or GPL licence, `fetch` downloads that version's .dsc and every
file it names, and verifies them two ways.
  1. The Ubuntu archive's InRelease for the build machine's release (and its -updates and -security pockets) is checked
     with gpgv against /usr/share/keyrings/ubuntu-archive-keyring.gpg, its Sources indexes against the SHA-256 InRelease
     gives, and each downloaded file, the .dsc among them, against the SHA-256 the index gives.
  2. Each file is checked against the .dsc's own Checksums-Sha256.
A version the current indexes no longer list (a newer one replaced it) is taken from Launchpad, which keeps every
published version, and checked against its .dsc only, which the source list says. A source that cannot be fetched or
does not verify fails the run, naming it.

The files go into tar archives of at most --max-bytes each (default 1.9 GB, under GitHub's 2 GB per release file),
<prefix>appimage-source-<n>.tar, each source in a folder <source>_<version>/. `fetch` then rewrites
<prefix>appimage-sources.txt to name, for each source, the archive that holds it and where it is published.
`estimate` adds up the sizes the indexes give, without downloading the sources.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import lzma
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from appimage_notices import COPYLEFT, distro_id  # noqa: E402

ARCHIVE = os.environ.get("UBUNTU_SOURCE_MIRROR", "http://archive.ubuntu.com/ubuntu")
KEYRING = "/usr/share/keyrings/ubuntu-archive-keyring.gpg"
COMPONENTS = ("main", "restricted", "universe", "multiverse")
LAUNCHPAD = "https://api.launchpad.net/1.0/ubuntu/+archive/primary"
MAX_BYTES = 1_900_000_000
# archive.ubuntu.com answers 403 to Python's default User-Agent, so every request names this tool.
USER_AGENT = "journeyman-release (+https://github.com/crystal-warden/Journeyman)"


def request(url: str) -> urllib.request.Request:
    return urllib.request.Request(url, headers={"User-Agent": USER_AGENT})


def get(url: str, attempts: int = 4) -> bytes:
    for attempt in range(1, attempts + 1):
        try:
            with urllib.request.urlopen(request(url), timeout=120) as r:
                return r.read()
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            if isinstance(e, urllib.error.HTTPError) and e.code == 404:
                raise
            if attempt == attempts:
                raise
            time.sleep(5 * attempt)
    raise AssertionError("unreachable")


def download(url: str, path: str) -> None:
    for attempt in range(1, 5):
        try:
            with urllib.request.urlopen(request(url), timeout=300) as r, open(path, "wb") as f:
                while chunk := r.read(1 << 20):
                    f.write(chunk)
            return
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            if isinstance(e, urllib.error.HTTPError) and e.code == 404 or attempt == 4:
                raise
            time.sleep(5 * attempt)


def sha256(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def codename() -> str:
    text = open("/etc/os-release", encoding="utf-8").read()
    m = re.search(r"^VERSION_CODENAME=(\S+)", text, re.M) or re.search(r"^UBUNTU_CODENAME=(\S+)", text, re.M)
    if not m:
        raise SystemExit("[appimage-sources] /etc/os-release names no release codename")
    return m.group(1).strip('"')


def checksums(field: str, text: str) -> dict[str, tuple[str, int]]:
    """The `Checksums-Sha256:` (or `SHA256:`) lines of a control paragraph: name -> (sha256, size)."""
    m = re.search(rf"^{field}:\s*\n((?:[ \t].*\n?)+)", text, re.M)
    out = {}
    for line in (m.group(1).splitlines() if m else []):
        parts = line.split()
        if len(parts) == 3:
            out[parts[2]] = (parts[0], int(parts[1]))
    return out


def verified_index(series: str, workdir: str) -> dict[tuple[str, str], dict]:
    """Every source package in the signed indexes of `series` and its -updates and -security pockets."""
    index: dict[tuple[str, str], dict] = {}
    for pocket in (series, f"{series}-updates", f"{series}-security"):
        inrelease = os.path.join(workdir, f"{pocket}.InRelease")
        with open(inrelease, "wb") as f:
            f.write(get(f"{ARCHIVE}/dists/{pocket}/InRelease"))
        r = subprocess.run(["gpgv", "--keyring", KEYRING, "--output", inrelease + ".txt", inrelease], capture_output=True,
                           text=True)
        if r.returncode != 0:
            raise SystemExit(f"[appimage-sources] {pocket}/InRelease does not verify with {KEYRING}: {r.stderr.strip()}")
        release = open(inrelease + ".txt", encoding="utf-8").read()
        sums = checksums("SHA256", release)
        for comp in COMPONENTS:
            name = f"{comp}/source/Sources.xz"
            if name not in sums:
                continue
            # The index is fetched by its hash, as apt does, so a mirror replacing the file during the run cannot hand
            # back a different one than InRelease lists. A mirror without by-hash gets the plain path.
            digest = sums[name][0]
            try:
                data = get(f"{ARCHIVE}/dists/{pocket}/{comp}/source/by-hash/SHA256/{digest}")
            except urllib.error.HTTPError as e:
                if e.code != 404:
                    raise
                data = get(f"{ARCHIVE}/dists/{pocket}/{name}")
            if hashlib.sha256(data).hexdigest() != digest:
                raise SystemExit(f"[appimage-sources] {pocket}/{name} does not match its SHA-256 in InRelease")
            for para in lzma.decompress(data).decode("utf-8", "replace").split("\n\n"):
                pkg = re.search(r"^Package:\s*(\S+)", para, re.M)
                ver = re.search(r"^Version:\s*(\S+)", para, re.M)
                d = re.search(r"^Directory:\s*(\S+)", para, re.M)
                if pkg and ver and d:
                    index[(pkg.group(1), ver.group(1))] = {
                        "directory": d.group(1), "files": checksums("Checksums-Sha256", para + "\n"), "pocket": pocket}
    return index


def launchpad_files(source: str, version: str) -> list[str]:
    q = urllib.parse.urlencode({"ws.op": "getPublishedSources", "source_name": source, "version": version,
                                "exact_match": "true"})
    pubs = json.loads(get(f"{LAUNCHPAD}?{q}"))["entries"]
    if not pubs:
        raise SystemExit(f"[appimage-sources] Launchpad has no {source} {version}")
    return json.loads(get(pubs[0]["self_link"] + "?ws.op=sourceFileUrls"))


def check_against_dsc(folder: str, dsc_name: str) -> list[str]:
    dsc = open(os.path.join(folder, dsc_name), encoding="utf-8", errors="replace").read()
    problems = []
    listed = checksums("Checksums-Sha256", dsc)
    if not listed:
        problems.append(f"{dsc_name} lists no Checksums-Sha256")
    for name, (digest, size) in listed.items():
        p = os.path.join(folder, name)
        if not os.path.isfile(p):
            problems.append(f"{name}, listed in {dsc_name}, was not downloaded")
        elif os.path.getsize(p) != size or sha256(p) != digest:
            problems.append(f"{name} does not match {dsc_name}")
    return problems


def wanted(listing: dict, only: set[str] | None) -> list[dict]:
    """The LGPL and GPL source packages of the library list, each once."""
    seen: dict[tuple[str, str], dict] = {}
    for pkg, p in sorted(listing["packages"].items()):
        if not any(COPYLEFT.search(x) for x in p.get("licences", [])):
            continue
        key = (p["source"], p["source_version"])
        entry = seen.setdefault(key, {"source": key[0], "version": key[1], "binaries": [], "licences": []})
        entry["binaries"].append(f"{pkg} {p.get('version', '')}")
        entry["licences"] += [x for x in p["licences"] if COPYLEFT.search(x) and x not in entry["licences"]]
    return [e for e in seen.values() if only is None or e["source"] in only]


def fetch_one(entry: dict, index: dict, folder: str) -> tuple[list[str], str]:
    """Download one source into `folder`; returns the problems and how it was verified."""
    os.makedirs(folder, exist_ok=True)
    src, ver = entry["source"], entry["version"]
    hit = index.get((src, ver))
    if hit:
        for name, (digest, size) in hit["files"].items():
            p = os.path.join(folder, name)
            download(f"{ARCHIVE}/{hit['directory']}/{urllib.parse.quote(name)}", p)
            if os.path.getsize(p) != size or sha256(p) != digest:
                return [f"{src} {ver}: {name} does not match the signed {hit['pocket']} index"], ""
        how = f"signed archive index ({hit['pocket']}) and the .dsc"
    else:
        for url in launchpad_files(src, ver):
            download(url, os.path.join(folder, urllib.parse.unquote(url.rsplit("/", 1)[1])))
        how = "the .dsc only (Launchpad; the current archive index no longer lists this version)"
    dscs = [n for n in os.listdir(folder) if n.endswith(".dsc")]
    if len(dscs) != 1:
        return [f"{src} {ver}: expected one .dsc, found {dscs}"], ""
    problems = check_against_dsc(folder, dscs[0])
    return [f"{src} {ver}: {p}" for p in problems], how


def pack(staged: list[tuple[dict, str]], out: str, prefix: str, max_bytes: int) -> dict[str, str]:
    """Pack each source folder into numbered tar archives under `max_bytes`; returns source folder -> archive name."""
    where: dict[str, str] = {}
    n, size, tar = 0, 0, None
    for entry, folder in staged:
        need = sum(os.path.getsize(os.path.join(folder, f)) for f in os.listdir(folder)) + 1024 * (len(os.listdir(folder)) + 2)
        if need > max_bytes:
            raise SystemExit(f"[appimage-sources] {entry['source']} {entry['version']} alone is larger than {max_bytes} bytes")
        if tar is None or size + need > max_bytes:
            if tar:
                tar.close()
            n += 1
            size = 20480  # the end-of-archive blocks tar pads with
            tar = tarfile.open(os.path.join(out, f"{prefix}appimage-source-{n}.tar"), "w", format=tarfile.PAX_FORMAT)
        tar.add(folder, arcname=os.path.basename(folder))
        size += need
        where[os.path.basename(folder)] = f"{prefix}appimage-source-{n}.tar"
    if tar:
        tar.close()
    return where


def fetch(listing_path: str, out: str, prefix: str, only: set[str] | None, max_bytes: int) -> int:
    if distro_id() != "ubuntu":
        print("::error::the AppImage sources are fetched on an Ubuntu build machine only")
        return 1
    listing = json.load(open(listing_path, encoding="utf-8"))
    sources = wanted(listing, only)
    problems: list[str] = []
    with tempfile.TemporaryDirectory() as work:
        index = verified_index(codename(), work)
        staged = []
        for entry in sources:
            folder = os.path.join(work, "src", f"{entry['source']}_{entry['version']}")
            try:
                bad, how = fetch_one(entry, index, folder)
            except (urllib.error.URLError, OSError, SystemExit, KeyError, ValueError) as e:
                bad, how = [f"{entry['source']} {entry['version']}: could not be fetched ({e})"], ""
            problems += bad
            if not bad:
                entry["verified"] = how
                entry["files"] = sorted(os.listdir(folder))
                staged.append((entry, folder))
                print(f"[appimage-sources] {entry['source']} {entry['version']}: {len(entry['files'])} files, verified by {how}")
        for p in problems:
            print(f"::error::{p}")
        if problems:
            return 1
        where = pack(staged, out, prefix, max_bytes)
    lines = [
        "Journeyman AppImage: source for its LGPL and GPL libraries",
        "",
        "Each entry names a source package, the exact version the AppImage carries a build of, the archive attached to",
        "this release that holds it (in the folder <source>_<version>/), and where it is published.",
        "",
    ]
    for entry in sources:
        folder = f"{entry['source']}_{entry['version']}"
        lines.append(f"{entry['source']} {entry['version']}  ({', '.join(entry['licences'])})")
        lines.append(f"  built into: {', '.join(entry['binaries'])}")
        lines.append(f"  attached: {where[folder]}, folder {folder}/: {', '.join(entry['files'])}")
        lines.append(f"  verified by: {entry['verified']}")
        lines.append(f"  published: https://launchpad.net/ubuntu/+source/{entry['source']}/{entry['version']}")
    with open(os.path.join(out, f"{prefix}appimage-sources.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    total = sum(os.path.getsize(os.path.join(out, a)) for a in set(where.values()))
    print(f"[appimage-sources] {len(sources)} sources in {len(set(where.values()))} archive(s), {total} bytes")
    return 0


def estimate(listing_path: str) -> int:
    listing = json.load(open(listing_path, encoding="utf-8"))
    sources = wanted(listing, None)
    with tempfile.TemporaryDirectory() as work:
        index = verified_index(codename(), work)
    total, missing = 0, []
    for e in sources:
        hit = index.get((e["source"], e["version"]))
        if hit:
            total += sum(size for _d, size in hit["files"].values())
        else:
            missing.append(f"{e['source']} {e['version']}")
    print(f"[appimage-sources] {len(sources)} sources, {total} bytes for the {len(sources) - len(missing)} in the current "
          f"indexes; not in them (taken from Launchpad): {missing or 'none'}")
    return 0


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    f = sub.add_parser("fetch")
    f.add_argument("listing")
    f.add_argument("--out", required=True)
    f.add_argument("--prefix", default="")
    f.add_argument("--only", help="comma-separated source packages (for a test)")
    f.add_argument("--max-bytes", type=int, default=MAX_BYTES)
    e = sub.add_parser("estimate")
    e.add_argument("listing")
    args = ap.parse_args(argv)
    if args.cmd == "estimate":
        return estimate(args.listing)
    return fetch(args.listing, args.out, args.prefix, set(args.only.split(",")) if args.only else None, args.max_bytes)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
