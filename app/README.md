# Journeyman shell (`app/`)

This folder holds the Journeyman shell. It has four panels, a reader, a code editor, a terminal that runs the
learner's code in a sandbox and the optional AI mentor, around the toolchain a pack brings. Everything runs on the
computer. There is no account and no telemetry.

The shell is one of three parts, each licensed on its own (see [`/LICENSING.md`](../LICENSING.md)).

- **The shell**, here. The content and the routing kernel plug into it. Without them it is still a working shell
  with nothing loaded.
- **The routing kernel**, PrismPath (Apache-2.0). It is vendored under `src/prismpath/` and `src-tauri/vendor/`, and
  feature gated so a build without it compiles and runs.
- **Content packs.** They load at runtime from their own repositories and are never committed here.

## The separation, in one command

```bash
npm run verify:shell     # the acid test: the shell builds + bundles with NO kernel and NO pack
```

Removing the kernel removes lesson routing. Removing the pack removes the book. The IDE, terminal, sandbox,
ledger and mentor plumbing keep working, and each absence is a named state in the UI, never a silent degrade.

## Develop

```bash
npm ci
npm run tauri dev        # the desktop shell (the real product surface)
npm run dev              # browser-only preview (no toolchain/sandbox; kernel via the vendored .mjs)
```

A pack must be PLACED to have curriculum (packs live in their own repositories, and `public/packs/` is
gitignored):

```bash
npm run pack:place -- /path/to/<pack-repository>/packs/<id>
npm run pack:place -- /path/to/<pack-repository>/packs/<id> --install [--identity <bundle id>]
npm run pack:place -- /path/to/<pack-repository>/packs/<id> --uninstall [--identity <bundle id>]
```

A placed pack that declares host mode is refused until a manifest in app data attests it. `--install` is the
developer's deliberate attestation. It also writes the pack's `manifest.json`, and only that, to
`<app data>/attested/<id>/manifest.json` for one app identity, the QA identity `com.crystalwarden.journeyman.qa` unless
`--identity` names another (`tauri dev` uses the real app's identifier, which is refused unless named), and prints the
pack id, sandbox mode and path. It lasts across launches (it is outside `packs/`, whose unsigned folders every start
moves aside) and holds while the placed manifest's toolchain block is the one the app runs, so place and `--install`
again after changing it. `--uninstall` removes that file, and one left at the old place (`packs/<id>/manifest.json`
alone).

### First-run asset fetches (not committed)

`npm run tauri dev` and `npm run tauri build` run these first (`scripts/prepare-bundle.mjs`), skipping what is current.

```bash
python3 scripts/fetch-embedder.py     # pinned bge-small-en-v1.5 (semantic tier)
python3 scripts/fetch-sidecar.py      # llama.cpp mentor sidecar (per platform)
```

A pack owns its toolchain and its vendored crates. The shell does not fetch a language toolchain.
The pack fetches its own per-triple toolchain (`<pack>/tools/fetch-toolchain.py` →
`packs/<id>/toolchain/`), and `npm run pack:place` mirrors it to the native resolver location; at
runtime the app auto-places it into the per-user cache. A pack with no toolchain (reading/mentor
packs) needs none of this.

The mentor model downloads only when the learner asks, and its SHA-256 digest is checked. For development, an
override in `.env` can point the mentor at a local server instead. See `.env.example`.

## Gates

```bash
npx vitest run                        # frontend unit + certification suites
npm run lint                          # eslint + prettier
npm run build                         # tsc -b && vite build
(cd src-tauri && cargo test)          # native: sandbox, ledger, kernel, capabilities
npm run verify:shell                  # the pack-less / kernel-less acid test
npm run verify:learner                # a real build and run against the real sandbox
npm run verify:vendor                 # the Rust pack's vendored dependencies compile + run offline
npm run flows:validate                # certify a PLACED pack's flows against the kernel + contract (packs with lessons)
(cd src-tauri && cargo run --example probe)   # tier + sandbox posture, no window
```

## Layout

```
app/
  src/
    content/     # the pack loader — the shell's one doorway to curriculum
    flows/       # the routing seam: kernelClient (FlowKernel interface), registry, observable-events contract
    prismpath/   # the VENDORED kernel + frozen conformance corpora (see VENDORED.md; do not edit)
    guard/       # the mentor's safety boundary (a native capability — see below)
    ledger/      # the hash-chained practice record + Commit to Record
    hooks/, components/, a11y/, utils/, store/, telemetry/, safety/
  src-tauri/     # the Rust shell: sandbox, toolchain runner, embedder, capability resolver, serve mode
    embedder/    # the pinned bge weights, fetched by scripts/fetch-embedder.py (gitignored)
    toolchain/   # fetched, gitignored
  public/packs/  # PLACED packs (gitignored — pack content never lives here)
  scripts/       # shell tooling: fetch-*, verify_*, place-pack, flow validator/fixtures
```

## Two load-bearing rules

- **The guard is native, the kernel is a plug.** The mentor must never ship without its safety
  boundary, so `src/guard/` stays in the shell even in a kernel-less build. Its _spec and frozen
  vectors_ are vendored-from-PrismPath artifacts (pinned provenance); the boundary itself is the
  shell's. Removing the kernel removes routing, never the refusal.
- **Never edit the vendored kernel or a placed pack.** The kernel's contract lives in PrismPath
  (`src/prismpath/VENDORED.md` pins the commit; re-vendor as one unit). Pack content is pack data.
  The shell verifies what it is given and does not author it.

See [`/LICENSING.md`](../LICENSING.md) for the license map and [`src-tauri/SANDBOX.md`](src-tauri/SANDBOX.md) for the
sandbox. The top-level [`README.md`](../README.md) has the full build steps.
