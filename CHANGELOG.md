# Changelog

## 0.9.1 (2026-12-02)

A fix release.

- A program's background processes end with its run or terminal session. Before, a program that exited at the wrong
  moment could leave a background process running, still inside the sandbox, until Journeyman quit.

## 0.9.0 (2026-11-30)

The first public release. It runs on Linux, macOS and Windows. Linux and Windows downloads are on the Releases page.
On macOS you clone the repository and build the app, using the steps in [README.md](README.md).

### What is in it
- A reader, a code editor, a terminal and a debugger, with programs run in a sandbox.
- Two reading packs, the Rust book and the official Python documentation. Each is a signed `.jmpack` file attached to
  a release in its own repository, installed with File > Install Pack from File. Neither has guided lessons.
- An optional AI mentor that runs on your computer. It is off by default. Reading, the editor and the terminal need no
  model. The app asks before it downloads one.
- A code map that shows where a function is defined and what calls it.
- A practice record that stays on your computer.
- A Network connection setting, checked by default. With it unchecked, Journeyman makes no network request at all.
- An Apache-2.0 licence for the app.

### Not in it
- No guided lessons, courses or grading. The lesson engine is still in the code and shows nothing for a pack
  without lessons.
- No paid packs, licence keys or purchases.
- No automatic updates. The app updater is a Cargo feature that is off by default.
