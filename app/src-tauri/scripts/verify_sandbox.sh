#!/usr/bin/env bash
# Journeyman sandbox verification gate.
#
# Attacks the sandbox the app actually uses — Landlock + seccomp + rlimits, the Linux default — and asserts it
# confines hostile code. It does this by running the escape-and-containment test suite, which drives the SAME code
# path the terminal does (`wrap_sandboxed_command_in` -> Landlock child -> seccomp -> rlimits), with real processes.
# The old gate drove `bwrap` directly; bwrap is now only the opt-in fallback (`JOURNEYMAN_SANDBOX=bwrap`), so a
# bwrap-only gate proved the wrong thing.
#
# Exits non-zero if any containment or escape test fails.
#
# The fork-bomb and memory-bomb tests create real (but BOUNDED) hostile processes, so run the whole thing inside a
# capped scope that cannot hurt the host:
#
#   systemd-run --user --scope -p MemoryMax=4G -p TasksMax=1500 -p MemorySwapMax=0 --unit=jm-sandbox-gate \
#       bash src-tauri/scripts/verify_sandbox.sh
#
# Usage (from app/):  bash src-tauri/scripts/verify_sandbox.sh
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_TAURI_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

FAILED=0
pass() { echo "  PASS $1"; }
fail() { echo "  FAIL $1"; FAILED=1; }

echo "=== JOURNEYMAN SANDBOX VERIFICATION GATE ==="
echo

if [ "$(uname -s)" != "Linux" ]; then
  echo "  This gate certifies the Linux sandbox (Landlock + seccomp + rlimits)."
  echo "  macOS (sandbox-exec) and Windows (wincage) have their own test binaries:"
  echo "    macOS:   cargo test --lib  (the macos_* sandbox tests, which run only on macOS)"
  echo "    Windows: cargo test -p wincage --test windows_escape  (on the Windows box)"
  exit 1
fi

# ---------------------------------------------------------------------------
echo "[1/2] Isolation prerequisites (the Landlock default)"
# ---------------------------------------------------------------------------
if [ -d /sys/kernel/security/landlock ] || grep -qi landlock /proc/filesystems 2>/dev/null; then
  pass "Landlock LSM present in the kernel"
else
  echo "  NOTE: could not confirm Landlock from /sys; the suite reports the active level and asserts on it."
fi
if [ -f /sys/fs/cgroup/cgroup.controllers ]; then
  pass "cgroup v2 present (aggregate caps available where user systemd delegates a scope)"
else
  echo "  NOTE: no cgroup v2; runs fall back to per-process rlimits for memory and the relative RLIMIT_NPROC for procs."
fi

echo

# ---------------------------------------------------------------------------
echo "[2/2] Escape and containment suite (the real Landlock/seccomp/rlimit path)"
# ---------------------------------------------------------------------------
# The suite includes: writes outside the workspace blocked, host read-only, no network, a denied syscall refused,
# setsid/setpgid/namespace-clone refused, a bounded fork bomb stopped, a bounded memory bomb stopped, an aggregate
# cgroup cap, and that learner processes die with their run and with the app.
if (cd "${SRC_TAURI_DIR}" && cargo test --lib -- sandbox:: 2>&1 | tail -30); then
  pass "cargo test --lib sandbox:: passed (escape + containment + lifetime)"
else
  fail "cargo test --lib sandbox:: FAILED — see output above"
fi

echo
echo "---------------------------------------------------"
if [ "${FAILED}" -eq 0 ]; then
  echo "SANDBOX GATE PASSED — no escape succeeded, every limit held. Exiting 0."
  exit 0
else
  echo "SANDBOX GATE FAILED — containment is not proven. Exiting 1."
  exit 1
fi
