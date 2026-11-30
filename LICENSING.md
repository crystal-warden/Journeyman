# Licensing map

The Journeyman shell is released under the Apache License 2.0 ([LICENSE](LICENSE), with [NOTICE](NOTICE)).
This file maps what else a build contains and which licence covers it. The seams are enforced in code and gates
(`npm run verify:shell` proves the shell builds and runs with the kernel and packs removed).

| layer | paths | license |
| --- | --- | --- |
| **Journeyman shell** (IDE, terminal, sandbox, ledger, mentor plumbing, capability resolver, pack loader) | `app/` except the exclusions below | **Apache-2.0**, see [LICENSE](LICENSE). |
| **App icons** | `app/src-tauri/icons/` | Made for Journeyman with an AI model, and released with the shell under **Apache-2.0**. |
| **Content packs** (the books and docs a reader opens) | installed at runtime from `.jmpack` archives, or placed into the gitignored `app/public/packs/` for development | **Each pack carries its own license** and its own `NOTICE.md` for third-party text inside it. The Rust book pack and the Python docs pack are separate repositories. This repository holds no pack content. |
| **PrismPath kernel** (the default routing engine) | vendored artifacts in `app/src/prismpath/` (see its `VENDORED.md`), native kernel via Cargo path dependency in `app/src-tauri/vendor/prismpath-rs/` | Apache-2.0, with its own headers kept. |
| **Fetched third-party artifacts** (never committed) | toolchains, llama.cpp sidecar, embedder model, mentor models | Each under its own upstream license, listed below. Fetch scripts pin versions and digests. `app/src-tauri/deny.toml` (run by `cargo deny`) and `app/scripts/license_gate.py` (`npm run audit:supplychain`) are the policy gates. |

## Third-party dependency inventory

The licence gate (`npm run audit:supplychain`, which runs `app/scripts/license_gate.py` with the allow-list in `app/src-tauri/deny.toml`) denies GPL and AGPL everywhere, and any other copyleft in our own code, packs, crates, npm packages and bundled binaries and models. LGPL is allowed only as unmodified system libraries inside the Linux AppImage, with their notices and source attached to the release. The Linux and Windows downloads carry the llama.cpp server, the embedding model and the Python interpreter, each under the licence listed below. Everything the app builds in or downloads is under a permissive licence, except bubblewrap, which is a separate program you may add (below).

| component                                                                               | role                                                                          | license                                                                                                                            | how it ships                                                                            |
| --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Tauri 2** (+ plugins)                                                                 | the cross-platform shell       | Apache-2.0 OR MIT                                                                                                                  | compiled in                                                                             |
| **llama.cpp** (ggml-org)                                                                | serves the mentor models | MIT                                                                                                                                | in the downloads as a separate program, and fetched by `scripts/fetch-sidecar.py` into a source build |
| **candle** (+ **tokenizers**, HF)                                                       | in-process embedder for semantic search  | MIT OR Apache-2.0 / Apache-2.0                                                                                                     | compiled in                                                                             |
| BAAI **bge-small-en-v1.5**                                                              | the pinned embedding model (revision + sha in `scripts/fetch-embedder.py`)    | MIT                                                                                                                                | in the downloads, and fetched and digest-verified in a source build                                                                |
| Qwen **Qwen3-4B-Instruct-2507** (GGUF)                                                  | the mentor model on most devices (`MENTOR_MODELS` manifest)                   | Apache-2.0                                                                                                                         | downloaded at the learner's request, digest-verified                                    |
| Ai2 **OLMo 3 7B Instruct** (Q4_K_M GGUF, converted by LM Studio) | a mentor model the learner may choose where the device has room (`MENTOR_MODELS` manifest) | Apache-2.0 | downloaded at the learner's request, digest-verified |
| Google DeepMind **Gemma 4 31B** (QAT Q4_0 GGUF)                                         | the mentor model on 24 GB+ graphics cards (`MENTOR_MODELS` manifest)          | Apache-2.0 (Google's Gemma 4 license page, ai.google.dev/gemma/docs/gemma_4_license, is the Apache 2.0 text)                       | downloaded at the learner's request, digest-verified                                    |
| **Rust toolchain** (rustc/cargo/std)                                                    | the learner's compiler, for the Rust book pack                                                | MIT OR Apache-2.0                                                                                                                  | downloaded from static.rust-lang.org at the learner's request                                           |
| **vendored crates** (rand, trpl, syn, quote and their dependencies) | offline `cargo add` for the Rust book's code                                       | various permissive (each crate's license files ride along in the vendor dir)                                                       | fetched for development, not in this repository or the downloads |
| **bubblewrap**                                                                          | sandbox namespaces          | LGPL-2.0-or-later. **A separate program the sandbox runs, never linked**, so no copyleft obligation attaches to the shell. It is a fallback to Landlock and seccomp on Linux. | the system's own `bwrap`. The downloads do not carry it. |
| **CPython** (python-build-standalone) | runs the Python docs pack's examples | PSF-2.0, with the licences of the libraries it bundles | in the downloads, and fetched by the Python pack's `tools/fetch-python.py` into a source build |
| **React, Vite, Zustand** (+ dev tooling)                                                | frontend                                                                      | MIT                                                                                                                                | compiled in / dev-only                                                                  |

`app/scripts/gen_notices.py` generates `app/src-tauri/THIRD_PARTY_NOTICES.txt`, which lists the licence text of what a build contains.

Notes:

- A pack that contains permissively licensed third-party text (for example a book) keeps that text under its own
  terms, recorded in the pack's `NOTICE.md`. The pack's compilation, index and curation carry the pack's own license.
- This repository holds no pack content. Packs are published from their own repositories.
