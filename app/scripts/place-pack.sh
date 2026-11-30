#!/usr/bin/env bash
# Place a content pack into this shell checkout for development / bundling.
#
#   npm run pack:place -- /path/to/<pack-repository>/packs/<id>
#   npm run pack:place -- /path/to/<pack-repository>/packs/<id> --install   [--identity <bundle id>]
#   npm run pack:place -- /path/to/<pack-repository>/packs/<id> --uninstall [--identity <bundle id>]
#
# Packs live in their own repositories; app/public/packs/ is gitignored here — the shell
# repo must never contain pack content (see /LICENSING.md). A pack-less shell is fully
# supported (npm run verify:shell).
#
# --install (opt-in) also attests the placed pack for one app identity: it writes the pack's manifest.json, and only
# that, to <app data>/attested/<id>/manifest.json, where the app's host-mode attestation looks beside the installed
# packs. It is not under packs/, whose unsigned folders every start moves
# aside. It is the developer's deliberate statement that this pack may run as its manifest declares, host mode included,
# in that identity's app, and it holds only while the placed manifest's toolchain block is the one the app runs. The
# pack must pass validate_pack, and it prints the pack id, the sandbox mode and the path it wrote. With no --identity
# it writes for the QA identity (com.crystalwarden.journeyman.qa); `tauri dev` uses the release identifier, which is
# the developer's real installed app, and that identity is refused unless --identity names it. --uninstall removes exactly
# that file (and the folder it made, when empty), and an attestation left at the old place, packs/<id>/manifest.json
# alone, and places nothing. --data-root <dir> replaces the OS data folder (tests).
set -euo pipefail
SRC="${1:-}"
if [ -z "$SRC" ] || [ ! -f "$SRC/manifest.json" ]; then
  echo "usage: npm run pack:place -- /path/to/<pack-repo>/packs/<id> [--install|--uninstall] [--identity <bundle id>]  (manifest.json not found at '$SRC')"
  exit 2
fi
shift
ATTEST=""
ATTEST_ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --install) ATTEST="install" ;;
    --uninstall) ATTEST="uninstall" ;;
    --identity|--data-root)
      [ $# -ge 2 ] || { echo "[pack:place] $1 needs a value"; exit 2; }
      ATTEST_ARGS+=("$1" "$2"); shift ;;
    *) echo "[pack:place] unknown argument '$1'"; exit 2 ;;
  esac
  shift
done
if [ -z "$ATTEST" ] && [ ${#ATTEST_ARGS[@]} -gt 0 ]; then
  echo "[pack:place] --identity and --data-root only go with --install or --uninstall"
  exit 2
fi
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Windows runners have `python`, not always `python3`.
PY="$(command -v python3 || command -v python)"
ATTESTER="$HERE/install_placed_manifest.mjs"
if [ "$ATTEST" = "uninstall" ]; then
  exec node "$ATTESTER" uninstall "$SRC" ${ATTEST_ARGS[@]+"${ATTEST_ARGS[@]}"}
fi
# Decide the attestation before anything changes, so a refused --install leaves the checkout and app data as they were.
if [ "$ATTEST" = "install" ]; then
  node "$ATTESTER" check "$SRC" ${ATTEST_ARGS[@]+"${ATTEST_ARGS[@]}"}
fi
ID="$("$PY" -c "import json,sys; print(json.load(open(sys.argv[1])).get('id', ''))" "$SRC/manifest.json")"
# The id names the folders removed below (public/packs/<id>, src-tauri/toolchains/<id>), so it is checked before any
# `rm`: 1 to 64 characters of [A-Za-z0-9._-], starting with a letter or digit, never `.` or `..` (an id of `../..`
# named the checkout itself). validate_pack's validPackId and the app's valid_pack_id hold a pack to the same
# (pack-id.sh; scripts/pack_id_cases.json checks every copy).
# shellcheck source=pack-id.sh
. "$HERE/pack-id.sh"
if ! valid_pack_id "$ID"; then
  echo "[pack:place] refused: the manifest's id '$ID' is not a valid pack id (1-64 characters of [A-Za-z0-9._-], starting with a letter or digit); nothing was placed or removed"
  exit 1
fi
DEST="$HERE/../public/packs/$ID"
rm -rf "$DEST"
mkdir -p "$(dirname "$DEST")"
cp -r "$SRC" "$DEST"
# The toolchain is NATIVE content (the sandbox runs it); the webview never fetches it. Keep the
# heavy per-triple bytes out of public/ (and therefore out of the built dist/) — they are mirrored to
# the native resolver location below instead.
rm -rf "$DEST/toolchain"
echo "[pack:place] placed pack '$ID' -> app/public/packs/$ID (gitignored; toolchain excluded)"

# A pack that BRINGS a toolchain (#34: the shell no longer bakes Rust) ships its per-triple bytes in
# `toolchain/`. Mirror them into the shell's resolver location (src-tauri/toolchains/<id>) so the sandbox
# and the learner_loop gate find them — the same place the shell used to fetch its own into. Large,
# gitignored on both sides; skipped when the pack carries no toolchain (reading/mentor packs).
if [ -d "$SRC/toolchain" ]; then
  # Namespaced by pack id: each pack's toolchain has its own slot, so placing one pack never deletes
  # another's (it used to mirror every pack into one shared src-tauri/toolchain, rm -rf first).
  TC_DEST="$HERE/../src-tauri/toolchains/$ID"
  echo "[pack:place] mirroring '$ID' toolchain -> app/src-tauri/toolchains/$ID"
  rm -rf "$TC_DEST"
  mkdir -p "$(dirname "$TC_DEST")"
  cp -r "$SRC/toolchain" "$TC_DEST"
fi

# Refresh the runtime pack-discovery index (the shell hardwires no pack; it reads this).
"$PY" "$HERE/gen-pack-index.py"

if [ "$ATTEST" = "install" ]; then
  node "$ATTESTER" install "$SRC" ${ATTEST_ARGS[@]+"${ATTEST_ARGS[@]}"}
fi
