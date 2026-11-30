#!/usr/bin/env bash
# Journeyman supply-chain & webview-hardening gate (TASK_13).
#
# Asserts the things we DOWNLOAD and RENDER are constrained:
#   1. every fetched artifact is digest-verified before it is executed/loaded
#   2. the model download URL is not caller-controllable
#   3. a Content-Security-Policy is set
#   4. the bundled corpus contains no executable markup
#
# Exits non-zero if any control is missing.  Usage: bash src-tauri/scripts/verify_supply_chain.sh
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_TAURI="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP="$(cd "${SRC_TAURI}/.." && pwd)"

MODEL_RS="${SRC_TAURI}/src/mentor/model.rs"
FAILED=0
pass() { echo "  OK  $1"; }
fail() { echo "  XX  $1"; FAILED=1; }

echo "=== JOURNEYMAN SUPPLY-CHAIN GATE ==="
echo

echo "[1/4] Download integrity"
if grep -q "MODEL_SHA256" "${MODEL_RS}"; then
  pass "model download pins a SHA-256"
else
  fail "no pinned model digest in mentor/model.rs"
fi

if grep -q "Integrity check FAILED" "${MODEL_RS}"; then
  pass "download_file_stream rejects digest mismatches"
else
  fail "download_file_stream has no integrity enforcement"
fi

for s in fetch-toolchain.py fetch-sidecar.py; do
  [ -f "${APP}/scripts/${s}" ] || continue
  if grep -q "verify_or_die" "${APP}/scripts/${s}"; then
    pass "${s} verifies its download"
  else
    fail "${s} installs an UNVERIFIED artifact (it is executed!)"
  fi
done

# The embedder is the fourth downloaded artifact and the only one loaded into OUR OWN process,
# so an unverified copy is code running inside the app rather than beside it.
if grep -q "refuse_unless_digest" "${APP}/scripts/fetch-embedder.py" && grep -q "checksum MISMATCH" "${APP}/scripts/fetch_common.py"; then
  pass "fetch-embedder.py verifies its download"
else
  fail "fetch-embedder.py installs an UNVERIFIED model (it is loaded in-process!)"
fi
if grep -Eq "^REVISION = \"[0-9a-f]{40}\"" "${APP}/scripts/fetch-embedder.py"; then
  pass "embedder revision is pinned to a commit, not a moving ref"
else
  fail "embedder revision is not pinned — a moving ref is not reproducible"
fi

echo
echo "[2/4] No caller-controlled download URL"
# Match the PARAMETER DECLARATION (`mock_url: Option<String>`), not prose — the doc comment on
# MODEL_URL deliberately mentions mock_url to explain why it was removed, and that must not trip the gate.
if grep -Eq "^[^/]*\bmock_url\s*:" "${MODEL_RS}"; then
  fail "start_model_download still accepts a caller-supplied URL (test seam in production)"
else
  pass "model URL is a constant, not a parameter"
fi

echo
echo "[3/4] Webview Content-Security-Policy"
CSP="$(python3 -c "
import json,sys
c=json.load(open('${SRC_TAURI}/tauri.conf.json'))
print(c.get('app',{}).get('security',{}).get('csp') or '')
" 2>/dev/null)"
if [ -z "${CSP}" ] || [ "${CSP}" = "None" ]; then
  fail "app.security.csp is null - an injected script would get invoke() access"
else
  pass "CSP set (${CSP:0:48}...)"
  case "${CSP}" in
    *"object-src 'none'"*) pass "object-src locked down" ;;
    *) fail "CSP does not set object-src 'none'" ;;
  esac
  case "${CSP}" in
    *"script-src 'self'"*) pass "script-src restricted to 'self'" ;;
    *) fail "CSP does not restrict script-src to 'self'" ;;
  esac
fi

echo
echo "[4/4] Pack markup is sanitized before it is rendered"
# Packs are no longer bundled in this repo (the old scripts/verify_corpus_safe.py went with the corpus when the
# packs split out), so the shell's own defence is what this gate owns: the one place that injects pack HTML
# must pass it through DOMPurify, and it must be the only dangerouslySetInnerHTML in the app source.
READER="${APP}/src/features/reader/ReaderPanel.tsx"
if grep -q "DOMPurify.sanitize(chapterContent)" "${READER}"; then
  pass "ReaderPanel sanitizes chapter HTML with DOMPurify"
else
  fail "ReaderPanel no longer sanitizes chapter HTML before injecting it"
fi
UNSAFE="$(grep -rlE "dangerouslySetInnerHTML=" "${APP}/src" --include=*.tsx --include=*.ts | grep -v -E "\.test\.|ReaderPanel\.tsx$" || true)"
if [ -z "${UNSAFE}" ]; then
  pass "no other component injects raw HTML"
else
  fail "raw HTML injected outside ReaderPanel: ${UNSAFE}"
fi

echo
echo "---------------------------------------------------"
if [ "${FAILED}" -eq 0 ]; then
  echo "SUPPLY-CHAIN GATE PASSED. Exiting 0."
  exit 0
else
  echo "SUPPLY-CHAIN GATE FAILED. Exiting 1."
  exit 1
fi
