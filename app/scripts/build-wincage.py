#!/usr/bin/env python3
"""Build the Windows execution cage (`wincage`, src-tauri/wincage) and stage it where the bundle takes it.

Tauri ships every `bundle.externalBin` beside the app (src-tauri/tauri.windows.conf.json names `bin/wincage`), and
`sandbox::find_wincage` looks for `wincage.exe` exactly there. Without it, learner programs on Windows run limited by
time only, which the app reports as `timeout-only`. Run before `tauri build` (or `tauri dev`) on Windows:

    python scripts/build-wincage.py

Python, not PowerShell: the Windows build box's antivirus kills script-running PowerShell (SANDBOX.md section 4).
"""
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
TAURI = os.path.normpath(os.path.join(HERE, "..", "src-tauri"))


def main():
    if os.name != "nt":
        sys.exit("[build-wincage] wincage is Windows-only")
    triple = next(l.split(": ", 1)[1] for l in subprocess.run(["rustc", "-vV"], capture_output=True, text=True,
                                                               check=True).stdout.splitlines() if l.startswith("host: "))
    print("[build-wincage] building wincage (release)...")
    subprocess.run(["cargo", "build", "--manifest-path", os.path.join(TAURI, "Cargo.toml"), "--release", "-p", "wincage"],
                   check=True)
    target = os.environ.get("CARGO_TARGET_DIR") or os.path.join(TAURI, "target")
    src = os.path.join(target, "release", "wincage.exe")
    dst = os.path.join(TAURI, "bin", f"wincage-{triple}.exe")
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    shutil.copyfile(src, dst)
    print(f"[build-wincage] placed {dst}")


if __name__ == "__main__":
    main()
