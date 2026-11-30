#!/usr/bin/env python3
"""Fetch the official llama.cpp `llama-server` binary for THIS platform into src-tauri/bin/.

Places `llama-server-<rust-target-triple>` (+ its shared libs) so Tauri's `externalBin` picks it up
at build time. Run this on each device before `npm run tauri dev|build`. Binaries are gitignored —
they are per-platform and must never be committed.

  python scripts/fetch-sidecar.py            # fetch the build we ship (the pinned tag) for this platform
  python scripts/fetch-sidecar.py --cpu      # the processor-only build instead (Windows and Linux)
  python scripts/fetch-sidecar.py --list     # show the platform -> asset mapping
  python scripts/fetch-sidecar.py --tag b10268   # pin a specific llama.cpp release
"""
from __future__ import annotations
import argparse
import json
import os
import platform
import shutil
import sys
import tarfile
import tempfile
import urllib.request
import zipfile

from fetch_common import download_with_retry, refuse_unless_digest, sha256_file

REPO = "ggml-org/llama.cpp"
BIN_DIR = os.path.normpath(
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "src-tauri", "bin"))

# (system, machine) -> (rust target triple, llama.cpp asset infix, archive ext, exe suffix)
# Windows x64 and Linux ship llama.cpp's Vulkan builds: they carry the same processor backends as the CPU builds and
# load the Vulkan one beside them only where a graphics driver offers it, so one build serves a machine with a graphics
# card (an RTX 4070 SUPER wrote 120 tokens a second against 14 to 20 on the processor, 2026-10-21) and one without.
# macOS builds use Metal already; Windows on ARM has no Vulkan build.
TRIPLES = {
    ("Linux", "x86_64"):   ("x86_64-unknown-linux-gnu",  "bin-ubuntu-vulkan-x64",   "tar.gz", ""),
    ("Linux", "aarch64"):  ("aarch64-unknown-linux-gnu", "bin-ubuntu-vulkan-arm64", "tar.gz", ""),
    ("Darwin", "x86_64"):  ("x86_64-apple-darwin",       "bin-macos-x64",    "tar.gz", ""),
    ("Darwin", "arm64"):   ("aarch64-apple-darwin",      "bin-macos-arm64",  "tar.gz", ""),
    ("Windows", "AMD64"):  ("x86_64-pc-windows-msvc",    "bin-win-vulkan-x64",  "zip",    ".exe"),
    ("Windows", "ARM64"):  ("aarch64-pc-windows-msvc",   "bin-win-cpu-arm64", "zip",   ".exe"),
}


_HAS_DATA_FILTER = hasattr(tarfile, "data_filter")  # PEP 706


def _safe_extract(tar, dest, members=None):
    """Extract `members` (all when None) into `dest`, refusing anything that would land outside it. Python 3.12 and the
    3.8 to 3.11 security releases have PEP 706's "data" filter; older ones (stock macOS has 3.9.6) get the same checks by
    hand: no absolute paths, no `..`, no link pointing outside `dest`, no device or FIFO files, no setuid bits."""
    if _HAS_DATA_FILTER:
        tar.extractall(dest, members=members, filter="data")
        return
    root = os.path.realpath(dest)

    def inside(path):
        full = os.path.realpath(os.path.join(root, path))
        return full == root or full.startswith(root + os.sep)

    for m in members if members is not None else tar.getmembers():
        if os.path.isabs(m.name) or ".." in m.name.replace("\\", "/").split("/") or not inside(m.name):
            raise SystemExit(f"refusing {m.name!r}: it would extract outside {dest}")
        if m.isdev() or m.isfifo():
            raise SystemExit(f"refusing {m.name!r}: a device or FIFO file")
        if m.issym() and not inside(os.path.join(os.path.dirname(m.name), m.linkname)):
            raise SystemExit(f"refusing {m.name!r}: a link out of {dest}")
        if m.islnk() and not inside(m.linkname):
            raise SystemExit(f"refusing {m.name!r}: a hard link out of {dest}")
        m.mode &= 0o755
        tar.extract(m, root)


def detect():
    system, machine = platform.system(), platform.machine()
    if system == "Darwin" and machine in ("arm64", "aarch64"):
        machine = "arm64"
    key = (system, machine)
    if key not in TRIPLES:
        sys.exit(f"Unsupported platform {key}. Supported: {sorted(TRIPLES)}")
    return TRIPLES[key]


def api_get(url, timeout):
    """GET a GitHub API url, with the token from GITHUB_TOKEN or GH_TOKEN when one is set.

    Without one a request counts against the 60 an hour GitHub allows each address, which a
    CI runner's address shares with every other job on it."""
    req = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json"})
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    if token and url.startswith("https://api.github.com/"):
        req.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def latest_tag():
    return api_get(f"https://api.github.com/repos/{REPO}/releases/latest", 30)["tag_name"]



def asset_digest(tag, asset_name):
    """Read the sha256 GitHub publishes for a release asset, or None if unavailable."""
    api = f"https://api.github.com/repos/{REPO}/releases/tags/{tag}"
    rel = api_get(api, 60)
    for a in rel.get("assets", []):
        if a.get("name") == asset_name:
            d = a.get("digest") or ""
            return d.split("sha256:")[-1].strip().lower() if "sha256:" in d else None
    return None


def verify_or_die(archive, tag, asset_name):
    """The sidecar is an EXECUTABLE we ship and run; never install one we cannot vouch for."""
    print(f"[fetch-sidecar] Verifying {asset_name} against the GitHub release digest ...")
    try:
        expected = asset_digest(tag, asset_name)
    except Exception as e:
        sys.exit(f"[fetch-sidecar] SECURITY: could not read release digest ({e}). Refusing to install.")
    if not expected:
        sys.exit(f"[fetch-sidecar] SECURITY: no sha256 digest published for {asset_name}. "
                 f"Refusing to install an unverifiable binary.")
    actual = sha256_file(archive).lower()
    refuse_unless_digest("fetch-sidecar", asset_name, expected, actual)
    print(f"[fetch-sidecar] Checksum OK ({actual[:16]}...)")


#: Mach-O constants. We parse the header rather than shelling out to `otool` so the check works on a
#: machine without the Xcode command-line tools — which is exactly the kind of machine that hits this.
_MH_MAGIC_64, _FAT_MAGIC, _FAT_CIGAM = 0xFEEDFACF, 0xCAFEBABE, 0xBEBAFECA
_LC_BUILD_VERSION = 0x32


def macho_min_os(path):
    """The minimum macOS version this Mach-O declares, as a (major, minor) tuple, or None.

    macOS refuses to load a binary built against a newer SDK than the running system, and the failure
    surfaces as a `dyld: Symbol not found` at exec time — which reads like a corrupt download rather
    than an OS-version mismatch. The requirement is stated in the file itself, so read it.
    """
    import struct

    def scan(fh, offset):
        fh.seek(offset)
        magic = struct.unpack("<I", fh.read(4))[0]
        if magic != _MH_MAGIC_64:
            return None
        # cputype, cpusubtype, filetype, ncmds, sizeofcmds, flags, reserved
        _, _, _, ncmds, _, _, _ = struct.unpack("<7I", fh.read(28))
        pos = offset + 32
        for _ in range(ncmds):
            fh.seek(pos)
            cmd, cmdsize = struct.unpack("<2I", fh.read(8))
            if cmdsize == 0:
                return None
            if cmd == _LC_BUILD_VERSION:
                _platform, minos, _sdk = struct.unpack("<3I", fh.read(12))
                return ((minos >> 16) & 0xFFFF, (minos >> 8) & 0xFF)
            pos += cmdsize
        return None

    try:
        with open(path, "rb") as fh:
            head = struct.unpack(">I", fh.read(4))[0]
            if head in (_FAT_MAGIC, _FAT_CIGAM):  # universal binary: the floor is the strictest slice
                nfat = struct.unpack(">I", fh.read(4))[0]
                offsets = []
                for i in range(nfat):
                    fh.seek(8 + i * 20)
                    _, _, off, _, _ = struct.unpack(">5I", fh.read(20))
                    offsets.append(off)
                found = [v for v in (scan(fh, o) for o in offsets) if v]
                return max(found) if found else None
            return scan(fh, 0)
    except Exception:
        return None


def verify_min_os_or_die(paths):
    """Refuse to install a sidecar this machine cannot execute, and say so in OS-version terms."""
    if platform.system() != "Darwin":
        return
    running_str = platform.mac_ver()[0] or "0"
    running = tuple(int(x) for x in (running_str.split(".") + ["0"])[:2])
    floors = {p: macho_min_os(p) for p in paths}
    worst = max((v for v in floors.values() if v), default=None)
    if worst is None:
        print("[fetch-sidecar] note: could not read a min-OS from the downloaded binaries.")
        return
    print(f"[fetch-sidecar] sidecar requires macOS {worst[0]}.{worst[1]}+; running {running_str}")
    if running < worst:
        offenders = sorted(os.path.basename(p) for p, v in floors.items() if v and v > running)
        sys.exit(
            f"[fetch-sidecar] INCOMPATIBLE: this release is built for macOS "
            f"{worst[0]}.{worst[1]}+ but this machine runs {running_str}. It would fail at launch "
            f"with a misleading 'dyld: Symbol not found'.\n"
            f"  affected: {', '.join(offenders[:4])}"
            f"{' …' if len(offenders) > 4 else ''}\n"
            f"  Fix: pin an older release with --tag <tag>, or build llama.cpp locally, or run on "
            f"macOS {worst[0]}.{worst[1]}+.")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--list", action="store_true")
    # Default to the pinned build, never "latest": since 2026-09 llama.cpp's
    # GitHub "latest" release is a versioned tag (v0.4.1) that ships NO Windows assets, so "latest"
    # 404s for Windows while b-tags still publish llama-<tag>-bin-win-cpu-x64.zip. Every platform's
    # sidecar must be the same build for the mentor to behave the same everywhere. b10268, not b10107: every release
    # from b10107 to b10267 built its macOS binaries for macOS 26 only, and b10268 is the first after them built for
    # macOS 13.3, the app's minimum (checked by reading each Mach-O's LC_BUILD_VERSION, 2026-10-29).
    ap.add_argument("--cpu", action="store_true", help="the processor-only build (Windows x64 and Linux)")
    ap.add_argument("--tag", default="b10268", help="pin a llama.cpp release tag (default: b10268, the build the app is tested with)")
    args = ap.parse_args()

    if args.list:
        for (sysname, mach), (triple, infix, ext, exe) in TRIPLES.items():
            print(f"  {sysname:8} {mach:8} -> bin/llama-server-{triple}{exe}   "
                  f"(asset llama-<tag>-{infix}.{ext})")
        return

    triple, infix, ext, exe = detect()
    if args.cpu:
        infix = {"bin-ubuntu-vulkan-x64": "bin-ubuntu-x64", "bin-ubuntu-vulkan-arm64": "bin-ubuntu-arm64",
                 "bin-win-vulkan-x64": "bin-win-cpu-x64"}.get(infix, infix)
    tag = args.tag or latest_tag()
    asset = f"llama-{tag}-{infix}.{ext}"
    url = f"https://github.com/{REPO}/releases/download/{tag}/{asset}"
    os.makedirs(BIN_DIR, exist_ok=True)
    print(f"[fetch-sidecar] {triple}: downloading {asset} ...")

    with tempfile.TemporaryDirectory() as td:
        arc = os.path.join(td, asset)
        # The archive is verified below, so retrying a failed download is safe.
        download_with_retry("fetch-sidecar", asset, lambda: urllib.request.urlretrieve(url, arc))
        verify_or_die(arc, tag, asset)
        ex = os.path.join(td, "x")
        if ext == "zip":
            zipfile.ZipFile(arc).extractall(ex)
        else:
            with tarfile.open(arc) as tar:
                _safe_extract(tar, ex)  # PEP 706: nothing outside `ex`, no special files

        server_src, libs = None, []
        for root, _, files in os.walk(ex):
            for f in files:
                p = os.path.join(root, f)
                if f in ("llama-server", "llama-server.exe"):
                    server_src = p
                elif f.endswith((".dylib", ".dll")) or f.endswith(".so") or ".so." in f:
                    libs.append(p)
        if not server_src:
            sys.exit(f"llama-server not found inside {asset}")

        # Check before installing: a binary this machine cannot run should never land in bin/, where
        # the only remaining symptom is a dyld error at first mentor use.
        verify_min_os_or_die([server_src] + libs)

        dst = os.path.join(BIN_DIR, f"llama-server-{triple}{exe}")
        shutil.copy2(server_src, dst)
        os.chmod(dst, 0o755)
        for lib in libs:
            shutil.copy2(lib, os.path.join(BIN_DIR, os.path.basename(lib)))

    print(f"[fetch-sidecar] placed {dst}")
    print(f"[fetch-sidecar] + {len(libs)} shared lib(s) in {BIN_DIR} (found via rpath $ORIGIN)")
    print("[fetch-sidecar] done. Provide a GGUF model via JOURNEYMAN_MODEL_PATH or the app-data dir.")


if __name__ == "__main__":
    main()
