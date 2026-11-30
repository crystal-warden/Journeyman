#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TAURI_DIR="$(cd "${SCRIPT_DIR}/../src-tauri" && pwd)"

# Tauri's build script checks that every `externalBin` exists, and building this launcher runs that build
# script, so on a fresh checkout the build would fail for want of its own output. A placeholder satisfies
# the check; the real binary replaces it below.
TRIPLE_EARLY=$(rustc -vV | sed -n 's/^host: //p')
mkdir -p "${TAURI_DIR}/bin"
[ -e "${TAURI_DIR}/bin/jm_sandbox_launch-${TRIPLE_EARLY}" ] || : > "${TAURI_DIR}/bin/jm_sandbox_launch-${TRIPLE_EARLY}"

echo "[build-mac-launcher] Building jm_sandbox_launch in release mode..."
cargo build --manifest-path "${TAURI_DIR}/Cargo.toml" --release --bin jm_sandbox_launch --features sandbox-launcher

TARGET_TRIPLE=$(rustc -vV | sed -n 's/^host: //p')

mkdir -p "${TAURI_DIR}/bin"
SRC_BIN="${TAURI_DIR}/target/release/jm_sandbox_launch"
DST_BIN="${TAURI_DIR}/bin/jm_sandbox_launch-${TARGET_TRIPLE}"

echo "[build-mac-launcher] Copying ${SRC_BIN} to ${DST_BIN}..."
cp "${SRC_BIN}" "${DST_BIN}"
chmod +x "${DST_BIN}"
echo "[build-mac-launcher] Placed ${DST_BIN}"
