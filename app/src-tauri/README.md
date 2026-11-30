# Journeyman Rust backend

This folder holds the Tauri 2 backend. The React app is in `app/src`. The top-level `README.md` has the full build
steps. This file covers the parts that live here.

## What you fetch before building

The binaries and models are gitignored. `npm run tauri dev` and `npm run tauri build` fetch them first
(`app/scripts/prepare-bundle.mjs`), skipping what is already present and current. To fetch them by hand, from `app/`:

```bash
python3 scripts/fetch-sidecar.py     # the llama.cpp server, as src-tauri/bin/llama-server-<target triple>
python3 scripts/fetch-embedder.py    # the small embedding model, into src-tauri/embedder/
```

`fetch-sidecar.py --list` shows which llama.cpp build each platform gets. On Windows, type `python` for `python3`.

## The mentor

The mentor is off by default. Nothing about it is downloaded or started until the learner turns it on in Settings
(`get_mentor_enabled` and `set_mentor_enabled` in `src/lib.rs`). Reading, the editor and the terminal work without
a model, and the app runs without a mentor when none is installed.

The model catalog is in `src/mentor/model.rs`. It holds Qwen3-4B-Instruct-2507 (most computers), OLMo 3 7B Instruct
and Gemma 4 31B (computers with a large graphics card). The app downloads a model only when the learner asks, from a
URL pinned to a repository revision, and checks the file against a pinned SHA-256.

To serve a model you already have, set `JOURNEYMAN_MODEL_PATH` to a `.gguf` file, or put one in the app data folder.
The app checks the variable first, then the device's catalog model, then any other catalog model, then `model.gguf`,
then any `*.gguf` there (`installed_model_path` in `src/mentor/model.rs`).

```bash
cd app
JOURNEYMAN_MODEL_PATH=/path/to/model.gguf npm run tauri dev
```

With the Network connection setting unchecked, the app makes no network request, including the model download
(`src/offline.rs`).

## Shared libraries for the sidecar

`externalBin` in `tauri.conf.json` bundles only the `llama-server` executable. The libraries that sit beside it in
`bin/` ride along through `bundle.resources`, which lists `bin/*`, `embedder/*` and `THIRD_PARTY_NOTICES.txt`.

When it starts the sidecar, `build_library_paths` in `src/lib.rs` puts the resource folder, its `bin/` and the
executable's folders on `LD_LIBRARY_PATH`, `DYLD_LIBRARY_PATH` and `PATH`. A debug build also searches `bin/` under the
current folder.

## Sandbox

How a learner's program is confined on each platform is in [SANDBOX.md](SANDBOX.md).
