# Contributing

Issues and pull requests are welcome. Before you open a pull request, run the checks below and describe what changed
for a learner in `CHANGELOG.md`.

## Checks

```bash
cd app
npx tsc -b && npx vitest run && npm run lint
cd src-tauri && cargo test --lib && cargo clippy --all-targets -- -D warnings
```

`app/README.md` and `app/src-tauri/README.md` describe the layout and the setup on each platform.

## Faster builds

`npm run tauri build -- --no-bundle` builds the app without its installers, which need your system's packaging tools.
On Linux, `npm run tauri build -- --bundles deb` builds the `.deb` only. `npm run tauri dev` runs the app in debug
mode with hot reload.

## What the build fetches

`npm run tauri dev` and `npm run tauri build` run `app/scripts/prepare-bundle.mjs` first, and add
`src-tauri/tauri.bundle-python.conf.json` so the interpreter is bundled. `npx tauri build` runs the same preparation but
needs `--config src-tauri/tauri.bundle-python.conf.json` given by hand. It runs these scripts, each
only when its output is missing or the script or its source has changed since the last run.

- `scripts/fetch-sidecar.py` fetches the llama.cpp server into `src-tauri/bin/`
- `scripts/fetch-embedder.py` fetches the embedding model into `src-tauri/embedder/`
- the Python pack's `tools/fetch-python.py` fetches the standalone CPython the Python pack runs with. The build checks
  out the pack at the commit in `scripts/python-pack.json` under `src-tauri/.prepare/python-pack`, runs the script there
  and moves the result to `src-tauri/toolchains/python`. The script pins the CPython build and its digests.
  `JOURNEYMAN_PYTHON_PACK_DIR` names a pack checkout to use instead, which is left as it is.
- `scripts/build-wincage.py` builds the execution cage on Windows
- `scripts/build-mac-launcher.sh` builds the sandbox launcher on macOS

The scripts are the source of truth for what is fetched and how it is checked, and you can run them by hand.
`node scripts/prepare-bundle.mjs --force` runs every step again. It finds Python as `python3`, then `python`, then
`py -3` on Windows, and never picks the Microsoft Store placeholder.

## The pack verification key

A release build compiles in the key in `app/src-tauri/pack-pubkey.txt`, the public half of the key that signs the
published packs. Set `JOURNEYMAN_PACK_PUBKEY` to 64 hex characters to build with another key. A debug build reads only
that variable, and without it trusts the key in `~/.config/journeyman/pack-signing.key`.

## Changing packs

If you are editing a pack, skip the signed archive. Run the app in debug mode and place the pack's folder straight into
it.

```bash
cd app
npm run tauri dev
# in another terminal, from app/
npm run pack:place -- /path/to/Journeyman-pack-rust/packs/rust-book
```

Each pack repository's `tools/build-pack-archive.py` signs that pack into a `.jmpack` and creates the debug key on
first use. The app only verifies packs. A pack fetches its own toolchain with its own tool, `tools/fetch-python.py` in the
Python pack or `tools/fetch-toolchain.py` in the Rust book pack. Run it in the pack's repository before placing the
pack. `app/README.md` has the rest of the commands, including `--install`.
