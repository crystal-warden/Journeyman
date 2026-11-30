# Building Journeyman on macOS

The steps are in the top-level [README.md](../../README.md) under "Build from source".

On a Mac you need the Xcode Command Line Tools (`xcode-select --install`), Node.js, Rust and Python 3.9 or later.
`npm run tauri build` in `app/` fetches the sidecar, the embedder and the Python interpreter and builds the sandbox
launcher first.

This release publishes no macOS download. A build you make yourself is not signed or notarized, so macOS may ask you to
approve it the first time you open it.
