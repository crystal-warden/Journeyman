# Vendored PrismPath copies

PrismPath is a separate, public Apache-2.0 project (github.com/crystal-warden/prismpath). Journeyman does not own it.
This folder and `src-tauri/vendor/prismpath-rs/` hold vendored copies of parts of it, kept byte for byte so you can
compare them with the original. Journeyman runs the PrismPath kernel in three implementations, and none of them floats
to a newer version on its own.

| artifact | what it is | taken from | identity |
|---|---|---|---|
| `prismpath.mjs` (here) | the JavaScript kernel the webview and vitest run, verbatim | `prismpath/portable/prismpath.mjs` in the PrismPath project | sha256 `7cd30d8c2e0ccc5c028b5c8ccfb0292f43a876524ba36e065bc12deea1908c38` |
| `conformance/predicates.json` | the predicate spec (1079 vectors) | `prismpath/portable/conformance/` in the PrismPath project, commit `790057e` | sha256 `49e17b9ceb45b25f…` |
| `conformance/flows.json` | the flow spec | same | sha256 `5c294462e9ef1a0a…` |
| `conformance/locked_flows.json` | the locked-routing spec (8 flows) | same | sha256 `4da0192c4209b44b…` |
| `src-tauri/vendor/prismpath-rs/` | the native Rust kernel, used as a Cargo path dependency | `prismpath-rs/` in the PrismPath project, commit `790057e`, taken with `git archive` | 32 files, sorted-sha256 content hash `da0ee0e5375fe752…` |

The content hash of `prismpath-rs/` is the one taken when it was vendored. Since then its `Cargo.toml` names the
public project as its `repository`.

The Python implementation is not vendored here. The PrismPath content pack ships it as the PrismPath wheel
`prismpath-0.1.0-py3-none-any.whl` (sha256 `65162e44…`), built from the same commit `790057e`.

The PrismPath Python package carries the engine and command line tool. The portable ports (JavaScript and others)
live elsewhere in the PrismPath project. So the `.mjs` is taken from a different place in the project than the specs
and the Rust crate, and it is pinned by its file hash. The conformance tests below certify it against the same specs.

The types are in `prismpath.d.mts`. It is hand-maintained and declares only the surface Journeyman uses, so the kernel
source stays untouched and new upstream exports are simply unused. The kernel and spec files are listed in
`.prettierignore`. A formatter once rewrote a vendored copy and broke the byte comparison, and a vendored artifact is
identified by its bytes.

## The parity rule

The three implementations are interchangeable only while all of them match the same frozen spec. So the specs above
are replayed in Journeyman's own tests on every run. They show the implementations agree within what the specs cover,
and not that they agree everywhere.

- `.mjs`: `src/prismpath/conformance.test.ts` (vitest) runs the predicate, flow and locked-routing specs.
- Native: `src-tauri/tests/locked_conformance.rs` (cargo) runs the locked-routing spec. The predicate and flow
  behavior is held by per-lesson golden outputs checked from both kernels (`lessons.test.ts` and `flows.rs`).
- Python: the pack's `tools/verify_toolchain.py` runs the declared commands from the placed wheel.

An upstream change that alters covered behavior turns a test red here, not in a learner's session. That happened once.
An earlier `.mjs` failed 10 of the 1079 predicate vectors, every one a negative number literal such as `when x >= -5`,
while the Rust crate passed them. Taking a newer `.mjs` restored agreement.

## Re-vendoring

Do it as one unit.

1. Start from a PrismPath commit whose own acceptance run is green, so Python, JavaScript and Rust already agree on the
   specs.
2. Take the specs and the Rust crate from the same commit. For the crate, run
   `git -C <prismpath checkout> archive --format=tar <rev> prismpath-rs | tar -x -C app/src-tauri/vendor`, and copy the
   three spec files verbatim. Record the commit and the content hashes in the table above.
3. Copy the `.mjs` verbatim with no formatting, and record its sha256.
4. Extend `prismpath.d.mts` only if the surface Journeyman uses grew.
5. Run the full test suite. A red conformance test means the JavaScript port lags the spec. Do not mix revisions.
   Take a newer `.mjs` or an older commit for the rest, and say which in the table. Regenerate lesson goldens only if
   serialization deliberately changed.

Never edit the kernel here. Changes belong in the PrismPath project first, and are then vendored again.
