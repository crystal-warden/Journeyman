#!/usr/bin/env bash
# The SHELL ACID TEST: Journeyman must be a functional harness with no kernel and no content
# pack — a fully equipped classroom with no teacher and no curriculum.
#
#   1. the native side compiles with the default kernel feature OFF (no prismpath-rs at all)
#   2. the frontend builds with VITE_JOURNEYMAN_NO_KERNEL=1 and the bundle contains NO vendored
#      kernel code (the flag makes the dynamic import statically dead)
#   3. the vitest suite passes — pack certification suites go vacuous without a pack, and the
#      loader/registry tests prove the explicit no-pack / no-kernel states
#   4. the copyleft gate passes — nothing the app ships carries GPL, LGPL, AGPL, or other copyleft
#      (scripts/license_gate.py; give it each pack with --pack before releasing that pack)
#   5. the readability ratchet passes — no new long file, long function, deep nesting, or deprecated
#      name beyond scripts/readability_baseline.json
#
# Shell seam check in script form: what remains after 1+2 is the shell someone may repurpose;
# what they removed is the kernel (Apache-2.0, PrismPath) and the content (pack-licensed).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="$HERE/.."

echo "[verify:shell] 1/5 native build without the kernel feature"
(cd "$APP/src-tauri" && cargo check --no-default-features --quiet)

echo "[verify:shell] 2/5 frontend build without the vendored kernel"
OUT="$(mktemp -d)"
trap 'rm -rf "$OUT"' EXIT
(cd "$APP" && VITE_JOURNEYMAN_NO_KERNEL=1 npx vite build --outDir "$OUT" --emptyOutDir >/dev/null)
# The vendored kernel begins with PrismPath's own banner; its presence in any emitted chunk
# means the exclusion silently stopped working.
if grep -rl "portabilityViolations" "$OUT/assets" >/dev/null 2>&1; then
  echo "[verify:shell] FAIL: the no-kernel bundle still contains kernel code"
  exit 1
fi

echo "[verify:shell] 3/5 shell test suite"
(cd "$APP" && npx vitest run --silent >/dev/null)

echo "[verify:shell] 4/5 copyleft gate"
python3 "$APP/scripts/test_license_gate.py" >/dev/null 2>&1 || { echo "[verify:shell] FAIL: the license gate's own tests fail"; exit 1; }
python3 "$APP/scripts/license_gate.py"

# The ratchet reads docs/vocabulary.json and runs only when that file is present.
if [ -f "$APP/../docs/vocabulary.json" ]; then
  echo "[verify:shell] 5/5 readability ratchet"
  python3 "$APP/scripts/readability_check.py"
else
  echo "[verify:shell] 5/5 readability ratchet skipped: docs/vocabulary.json is not in this checkout"
fi

echo "[verify:shell] OK — the bare shell builds, bundles kernel-free, and its gates hold"
