# Journeyman

Journeyman is a desktop app for learning. It is designed to streamline the process
for getting started by facilitating the development environment for you. It has a
reader, a code editor, a terminal that runs your programs in a sandbox, and an
optional AI mentor that runs on your own computer. Nothing leaves the computer
unless you send it.

The app is a shell. The books and courses are separate content packs that the shell
loads. This release ships two packs, the Rust book and the Python docs, and both are
for reading only. Guided lessons will be introduced in an upcoming release.

## Download

Linux (x86_64 and aarch64) and Windows x64 builds are on the Releases page. On Linux the
`.AppImage` runs on most distributions and the `.deb` installs on Debian and Ubuntu. On
Windows run the `x64-setup.exe` installer. To check a file, put it beside `SHA256SUMS` and run
`sha256sum -c SHA256SUMS --ignore-missing`.

## Build from source

On macOS, or to build it yourself, install Node.js 24, Rust, Python 3.9 or later and Git, then your platform's build tools.

* Linux (Debian or Ubuntu): `sudo apt-get install build-essential pkg-config libssl-dev libwebkit2gtk-4.1-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libsoup-3.0-dev bubblewrap`
* macOS: `xcode-select --install`
* Windows: Visual Studio 2022 Build Tools with the C++ workload

Then build it.

    git clone https://github.com/crystal-warden/Journeyman.git
    cd Journeyman/app
    npm ci
    npm run tauri build

The app is `app/src-tauri/target/release/journeyman` (`journeyman.exe` on Windows), and
its installers are in `app/src-tauri/target/release/bundle/`. The build fetches on its own
the llama.cpp server the mentor uses, the small search model, and the Python interpreter
the Python docs pack runs its examples with, each checked against a pinned digest.

## Install the two packs

The packs are signed `.jmpack` files attached to releases in their own repositories.

- https://github.com/crystal-warden/Journeyman-pack-rust/releases
- https://github.com/crystal-warden/Journeyman-pack-python/releases

Download the `.jmpack` file from each release, then in the app choose **File > Install Pack from File…**
and press **Verify & Install Pack**. The app checks the signature and every file before it installs
anything, and refuses a file that fails. Then pick the pack in the Library.

The Rust book pack asks, in the install dialog, whether to download the Rust toolchain (about 1 GB). On
Windows, start a new Rust project with `cargo new --vcs none <name>`, since the sandbox there does not
yet let cargo create the project's git repository.

## About this release

This is the first public release. There are no automatic updates yet.
Issues and pull requests are welcome.

The AI mentor is off by default, and everything else works without it. If you turn
it on, Journeyman checks what your computer can run and shows you the models that
fit, with one recommended. A computer without the memory for a model is offered none.
You choose the model, and nothing downloads until you press its download button.

Uncheck Network connection in Settings and Journeyman makes no network request at all.

## Licence

Journeyman is released under the Apache License 2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
[LICENSING.md](LICENSING.md) explains how the shell, the vendored PrismPath kernel and the content packs are licensed
separately. Third-party components and their licence texts are listed in
`app/src-tauri/THIRD_PARTY_NOTICES.txt`.

## Security

Please report a vulnerability privately, as [SECURITY.md](SECURITY.md) describes.

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) has the checks to run, the faster ways to build and the developer path for packs.
