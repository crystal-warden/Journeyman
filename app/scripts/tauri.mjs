#!/usr/bin/env node
// `npm run tauri <command>`: the Tauri CLI, with the bundled files prepared first for `dev` and `build`
// (scripts/prepare-bundle.mjs) and src-tauri/tauri.bundle-python.conf.json added, so the interpreter is bundled.
// Preparing here, before the CLI starts, keeps a first `tauri dev` from running out the CLI's wait for the dev server
// while the downloads run. tauri.conf.json's before commands run the same preparation again, which then skips every
// step, and cover `npx tauri build` too, which must pass the bundle-python config itself (the release workflow does).
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { delimiter, join } from "node:path";
import { appimageNotices, wantsAppImage } from "./appimage-notices.mjs";
import { APP, prepare } from "./prepare-bundle.mjs";

const args = process.argv.slice(2);
if (args[0] === "dev" || args[0] === "build") {
  if (prepare() !== 0) process.exit(1);
  // The interpreter prepare placed in src-tauri/toolchains/python goes into the bundle through this config, so the
  // Python docs pack runs its examples in a source build too. Later --config arguments merge on top of it.
  args.splice(1, 0, "--config", join(APP, "src-tauri", "tauri.bundle-python.conf.json"));
}
const cli = createRequire(import.meta.url).resolve("@tauri-apps/cli/tauri.js");
// The AppImage bundler (linuxdeploy) resolves every library the bundled programs load, and llama-server's libraries sit
// beside it in src-tauri/bin, found through its $ORIGIN rpath, which linuxdeploy does not follow. Without this the
// AppImage step stops with "Could not find dependency: libllama-server-impl.so". The release workflow sets the same.
if (process.platform === "linux") {
  const bin = join(APP, "src-tauri", "bin");
  const was = process.env.LD_LIBRARY_PATH;
  process.env.LD_LIBRARY_PATH = was ? `${bin}${delimiter}${was}` : bin;
}
const r = spawnSync(process.execPath, [cli, ...args], { stdio: "inherit" });
if (r.status !== 0) process.exit(r.status ?? 1);
// An AppImage carries system libraries (LGPL among them) from this machine: their notices go inside it, and a library
// whose licence is not found fails the build (scripts/appimage-notices.mjs).
if (args[0] === "build" && process.platform === "linux" && wantsAppImage(args.slice(1))) {
  process.exit(appimageNotices(args.slice(1)));
}
process.exit(0);
