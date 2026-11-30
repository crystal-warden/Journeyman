#!/usr/bin/env node
// The developer's deliberate attestation of a pack placed for development (`npm run pack:place -- <pack> --install`).
//
// `toolchain::attest_sandbox_mode` keeps a pack's host mode only when a manifest of the active pack in app data declares
// it for the very toolchain block the run uses: the installed pack's `<app data>/packs/<id>/manifest.json` (a signed
// .jmpack install or the seed), or the developer's attestation `<app data>/attested/<id>/manifest.json`, which
// this writes. A placed pack has neither, so its host mode is refused. This writes the placed pack's manifest.json, its
// own bytes and nothing else, to `attested/<id>/manifest.json` for one app identity, so a developer's placed pack can
// run in host mode in that identity's app. It is not under `packs/`: every start checks each folder there against the
// signature an install keeps and moves an unsigned one aside, which is what an attestation written to
// `packs/<id>/manifest.json` (before 2026-11-16) met at the next launch. `--uninstall` removes that one file, and an
// attestation left at that old place (a `packs/<id>` folder holding only manifest.json); `--install` removes the old
// one too.
//
//   node scripts/install_placed_manifest.mjs check     <pack-dir> [--identity <bundle id>] [--data-root <dir>]
//   node scripts/install_placed_manifest.mjs install   <pack-dir> [--identity <bundle id>] [--data-root <dir>]
//   node scripts/install_placed_manifest.mjs uninstall <pack-dir> [--identity <bundle id>] [--data-root <dir>]
//
// With no --identity it writes for the QA identity, `com.crystalwarden.journeyman.qa`: `tauri dev` and a plain build use
// the release identifier from tauri.conf.json, which is the developer's real installed app, so the only separate
// development identity is the one the QA builds pass (`--config '{"identifier":"com.crystalwarden.journeyman.qa"}'`).
// The real app's identity is refused unless --identity names it. --data-root replaces the OS data folder (the parent
// of each identity's app data, as Tauri's `app_data_dir` resolves it), for tests and gates.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { validatePack } from "./validate_pack.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/** The identity written for when --identity is not given: the QA builds' separate bundle identifier. */
export const DEFAULT_IDENTITY = "com.crystalwarden.journeyman.qa";

/** The developer's real app: the identifier tauri.conf.json gives every build that does not override it. */
export function realIdentity(confPath = join(HERE, "..", "src-tauri", "tauri.conf.json")) {
  return JSON.parse(readFileSync(confPath, "utf8")).identifier;
}

/** The folder Tauri's `app_data_dir` puts each identity's data under on this OS (`dirs::data_dir`). */
export function osDataRoot(env = process.env, platform = process.platform, home = homedir()) {
  if (platform === "darwin") return join(home, "Library", "Application Support");
  if (platform === "win32") return env.APPDATA || join(home, "AppData", "Roaming");
  return env.XDG_DATA_HOME && env.XDG_DATA_HOME.startsWith("/") ? env.XDG_DATA_HOME : join(home, ".local", "share");
}

const IDENTITY_RE = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;

/**
 * Everything the command would do, decided before anything is written: the pack's id and sandbox mode, the identity
 * and the manifest path, or the reason it is refused. `opts.identity` is the --identity value (absent = default).
 */
export function plan(packDir, opts = {}) {
  const fail = (why) => ({ ok: false, why });
  const manifestPath = join(packDir, "manifest.json");
  if (!existsSync(manifestPath)) return fail(`no manifest.json in ${packDir}`);
  const { problems } = validatePack(packDir);
  if (problems.length) return fail(`the pack fails validate_pack, so it is not attested:\n  ${problems.join("\n  ")}`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const identity = opts.identity ?? DEFAULT_IDENTITY;
  if (!IDENTITY_RE.test(identity) || identity.includes("..")) return fail(`'${identity}' is not a bundle identifier`);
  const real = opts.realIdentity ?? realIdentity();
  if (identity === real && opts.identity === undefined) {
    return fail(
      `${identity} is the developer's real installed app; name it with --identity ${identity} to attest there`,
    );
  }
  const appData = join(opts.dataRoot ?? osDataRoot(), identity);
  const packDirInApp = join(appData, "packs", manifest.id);
  const attestedDir = join(appData, "attested", manifest.id);
  const mode = manifest.toolchain?.sandbox?.mode === "host" ? "host" : "confined";
  return {
    ok: true,
    id: manifest.id,
    mode,
    identity,
    real: identity === real,
    manifestPath,
    appData,
    packDirInApp,
    attestedDir,
    dest: join(attestedDir, "manifest.json"),
    legacy: join(packDirInApp, "manifest.json"),
  };
}

/** Removes `file` and then its folder when that is left empty. Whether the file was there. */
function removeWithFolder(file) {
  if (!existsSync(file)) return false;
  unlinkSync(file);
  try {
    rmdirSync(dirname(file)); // the folder the attestation made, now empty; a non-empty one stays
  } catch {
    /* not empty or already gone */
  }
  return true;
}

/** Files other than manifest.json in the pack's folder in app data: a real install, which this never touches. */
function installedFiles(p) {
  return existsSync(p.packDirInApp) ? readdirSync(p.packDirInApp).filter((n) => n !== "manifest.json") : [];
}

/** Runs `action` (check, install, uninstall) and returns [exit code, lines printed]. */
export function run(action, packDir, opts = {}) {
  const p = plan(packDir, opts);
  if (!p.ok) return [1, [`[pack:place] refused: ${p.why}`]];
  const others = installedFiles(p);
  if (others.length) {
    return [
      1,
      [
        `[pack:place] refused: ${p.packDirInApp} holds an installed pack (${others.slice(0, 3).join(", ")}${others.length > 3 ? ", …" : ""}); remove it in the app first`,
      ],
    ];
  }
  const who = `${p.identity}${p.real ? " (the developer's real app)" : ""}`;
  if (action === "check") return [0, []];
  // `installedFiles` is empty here, so a `packs/<id>/manifest.json` alone is an attestation from before 2026-11-16.
  const legacyLine = () =>
    removeWithFolder(p.legacy)
      ? [`[pack:place] removed the old attestation of pack '${p.id}' for ${who}: ${p.legacy}`]
      : [];
  if (action === "install") {
    mkdirSync(p.attestedDir, { recursive: true });
    copyFileSync(p.manifestPath, p.dest);
    return [
      0,
      [`[pack:place] attested pack '${p.id}', sandbox mode ${p.mode}, for ${who}: wrote ${p.dest}`, ...legacyLine()],
    ];
  }
  if (action === "uninstall") {
    const lines = removeWithFolder(p.dest)
      ? [`[pack:place] removed the attestation of pack '${p.id}' for ${who}: ${p.dest}`]
      : [];
    lines.push(...legacyLine());
    return [0, lines.length ? lines : [`[pack:place] nothing to remove: no ${p.dest}`]];
  }
  return [2, [`unknown action '${action}'`]];
}

function main(argv) {
  const [action, packDir, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--identity" && rest[i + 1]) opts.identity = rest[++i];
    else if (rest[i] === "--data-root" && rest[i + 1]) opts.dataRoot = resolve(rest[++i]);
    else {
      console.error(`unknown argument '${rest[i]}'`);
      return 2;
    }
  }
  if (!["check", "install", "uninstall"].includes(action) || !packDir) {
    console.error(
      "usage: install_placed_manifest.mjs check|install|uninstall <pack-dir> [--identity <bundle id>] [--data-root <dir>]",
    );
    return 2;
  }
  const [code, lines] = run(action, packDir, opts);
  for (const l of lines) (code === 0 ? console.log : console.error)(l);
  return code;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
