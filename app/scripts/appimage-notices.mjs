#!/usr/bin/env node
// After a Linux build that made an AppImage: leave out what may not ship (the TIFF loader and libcanberra, with what only
// they need), write the notices for the system libraries linuxdeploy copied in, put them inside, repack the AppImage
// and check it (scripts/release/appimage_notices.py `finish` says how). A library with no licence found, or with only
// the GPL, fails the build.
//
//   node scripts/appimage-notices.mjs [--prefix journeyman-<target>-] -- <the tauri build arguments>
//
// The notices, the source list and the library list go to <bundle>/appimage-notices/. scripts/tauri.mjs runs this after
// `npm run tauri build`, and the release workflow after its build, so the two make the same AppImage. It needs
// readelf (binutils) and mksquashfs (squashfs-tools) on the build machine.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname } from "node:path";

const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(APP, "..", "scripts", "release", "appimage_notices.py");
/** Whether a `tauri build` command line asks for an AppImage (no --bundles means every format, AppImage among them). */
export function wantsAppImage(buildArgs) {
  if (buildArgs.includes("--no-bundle")) return false;
  const i = buildArgs.findIndex((a) => a === "--bundles" || a === "-b" || a.startsWith("--bundles="));
  if (i < 0) return true;
  const value = buildArgs[i].includes("=") ? buildArgs[i].split("=")[1] : (buildArgs[i + 1] ?? "");
  return value.split(",").includes("appimage");
}

/** The bundle folder a `tauri build` command line writes to. */
export function bundleDir(buildArgs, root = APP) {
  const t = buildArgs.findIndex((a) => a === "--target" || a === "-t");
  const target = t >= 0 ? buildArgs[t + 1] : null;
  const profile = buildArgs.includes("--debug") || buildArgs.includes("-d") ? "debug" : "release";
  return join(root, "src-tauri", "target", ...(target ? [target] : []), profile, "bundle");
}

function python(args) {
  return spawnSync("python3", [SCRIPT, ...args], { stdio: "inherit" }).status;
}

function appImageIn(dir) {
  const d = join(dir, "appimage");
  const found = existsSync(d) ? readdirSync(d).filter((n) => n.endsWith(".AppImage")) : [];
  return found.length === 1 ? join(d, found[0]) : null;
}

/** Returns the exit code. */
export function appimageNotices(buildArgs, prefix = "") {
  const bundle = bundleDir(buildArgs);
  const appimage = appImageIn(bundle);
  if (!appimage) {
    console.error(`[appimage-notices] no single AppImage in ${join(bundle, "appimage")}`);
    return 1;
  }
  const out = join(bundle, "appimage-notices");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const args = ["finish", appimage, "--own-bin", join(APP, "src-tauri", "bin"), "--out", out, "--prefix", prefix];
  if (python(args) !== 0) {
    console.error("[appimage-notices] the AppImage cannot ship as built: see the errors above");
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const sep = argv.indexOf("--");
  const own = sep < 0 ? argv : argv.slice(0, sep);
  const p = own.indexOf("--prefix");
  process.exit(appimageNotices(sep < 0 ? [] : argv.slice(sep + 1), p >= 0 ? own[p + 1] : ""));
}
