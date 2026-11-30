#!/usr/bin/env node
// Fetch or build what the app bundles besides its own code, before `tauri dev` and `tauri build`:
//
//   sidecar        the llama.cpp server the mentor uses        scripts/fetch-sidecar.py
//   embedder       the small embedding model for search        scripts/fetch-embedder.py
//   python         the interpreter the Python pack runs with   the Python pack's tools/fetch-python.py
//   wincage        the execution cage, Windows only            scripts/build-wincage.py
//   mac-launcher   the sandbox launcher, macOS only            scripts/build-mac-launcher.sh
//
// The Python and shell scripts stay the single source of truth for what is fetched and how it is checked. This file
// only decides when to run them. The interpreter comes from the Python pack's own tools/fetch-python.py, which pins the
// standalone CPython build and its digests: this file pins only the pack commit (scripts/python-pack.json), checks it
// out under src-tauri/.prepare/python-pack, runs the script there and moves its toolchain to src-tauri/toolchains/python,
// where tauri.bundle-python.conf.json bundles it. JOURNEYMAN_PYTHON_PACK_DIR names a checkout to use instead, which is
// copied from and left as it is (the release workflow checks the pack out itself). A step is skipped when its outputs are present and its stamp (src-tauri/.prepare/)
// says they came from the current inputs: the script itself and, for the two built programs, their source. A changed
// script or source runs the step again. Without a stamp the step runs, so files placed by hand are fetched once more.
//
// tauri.conf.json runs this from beforeDevCommand and beforeBuildCommand, and `npm run tauri dev|build`
// (scripts/tauri.mjs) runs it before the Tauri CLI starts, so a first `tauri dev` downloads before the CLI begins its
// wait for the dev server.
//
//   node scripts/prepare-bundle.mjs           run what is missing or out of date
//   node scripts/prepare-bundle.mjs --force   run every step
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const APP = join(dirname(fileURLToPath(import.meta.url)), "..");
const STAMPS = join("src-tauri", ".prepare");
const MIN_PYTHON = [3, 9];
export const PYTHON_PACK_PIN = "scripts/python-pack.json";
const PYTHON_PACK_CACHE = join("src-tauri", ".prepare", "python-pack");
export const NO_PYTHON =
  "[prepare] Python 3.9 or later is needed to fetch the bundled files. Install it from https://www.python.org/downloads/ and run the build again.";

/** The steps for a platform (`process.platform`) and Rust host triple. Paths are relative to the app folder. */
export function steps(platform, triple, env = process.env) {
  const exe = platform === "win32" ? ".exe" : "";
  const packDir = env.JOURNEYMAN_PYTHON_PACK_DIR || "";
  const list = [
    {
      name: "sidecar",
      runner: "python",
      script: "scripts/fetch-sidecar.py",
      inputs: ["scripts/fetch-sidecar.py", "scripts/fetch_common.py"],
      outputs: [`src-tauri/bin/llama-server-${triple}${exe}`],
    },
    {
      name: "embedder",
      runner: "python",
      script: "scripts/fetch-embedder.py",
      inputs: ["scripts/fetch-embedder.py", "scripts/fetch_common.py"],
      outputs: ["model.safetensors", "tokenizer.json", "config.json"].map((f) => `src-tauri/embedder/${f}`),
    },
    {
      name: "python",
      runner: "python",
      script: "tools/fetch-python.py",
      // Run in the pack checkout, which `before` makes (or JOURNEYMAN_PYTHON_PACK_DIR names).
      pack: packDir ? { dir: packDir, own: false } : { dir: PYTHON_PACK_CACHE, own: true },
      key: packDir,
      inputs: [PYTHON_PACK_PIN],
      outputs: [`src-tauri/toolchains/python/${triple}/${platform === "win32" ? "python.exe" : "bin/python3"}`],
    },
  ];
  if (platform === "win32") {
    list.push({
      name: "wincage",
      runner: "python",
      script: "scripts/build-wincage.py",
      inputs: ["scripts/build-wincage.py", "src-tauri/wincage", "src-tauri/Cargo.lock"],
      outputs: [`src-tauri/bin/wincage-${triple}.exe`],
    });
  }
  if (platform === "darwin") {
    // After the sidecar: the launcher is a binary of the app crate, so building it runs tauri-build, which checks that
    // every externalBin (llama-server among them) exists.
    list.push({
      name: "mac-launcher",
      runner: "bash",
      script: "scripts/build-mac-launcher.sh",
      inputs: ["scripts/build-mac-launcher.sh", "src-tauri/src/bin/jm_sandbox_launch.rs"],
      outputs: [`src-tauri/bin/jm_sandbox_launch-${triple}`],
    });
  }
  return list;
}

function filesUnder(root, rel) {
  const full = join(root, rel);
  if (!existsSync(full)) return [];
  if (!statSync(full).isDirectory()) return [rel];
  return readdirSync(full)
    .filter((n) => n !== "target")
    .sort()
    .flatMap((n) => filesUnder(root, join(rel, n)));
}

/** A digest of what a step's outputs depend on: its name, its script and every input file's path and bytes. */
export function fingerprint(root, step) {
  const h = createHash("sha256");
  h.update(`${step.name}\0${step.runner}\0${step.script}\0${step.key ?? ""}\0`);
  for (const input of step.inputs) {
    for (const f of filesUnder(root, input)) {
      h.update(relative(root, join(root, f)).split("\\").join("/") + "\0");
      h.update(readFileSync(join(root, f)));
      h.update("\0");
    }
  }
  return h.digest("hex");
}

function stampPath(root, step) {
  return join(root, STAMPS, `${step.name}.json`);
}

/** Whether every output exists and is not empty (CI's placeholders are empty) and the stamp matches the inputs. */
export function isCurrent(root, step) {
  const present = step.outputs.every((o) => existsSync(join(root, o)) && statSync(join(root, o)).size > 0);
  if (!present) return false;
  try {
    return JSON.parse(readFileSync(stampPath(root, step), "utf8")).fingerprint === fingerprint(root, step);
  } catch {
    return false;
  }
}

export function writeStamp(root, step) {
  mkdirSync(join(root, STAMPS), { recursive: true });
  writeFileSync(
    stampPath(root, step),
    JSON.stringify({ step: step.name, fingerprint: fingerprint(root, step) }) + "\n",
  );
}

/** Every file called `name` on PATH, in PATH order (with PATHEXT on Windows). */
export function onPath(name, { platform = process.platform, env = process.env, exists = existsSync } = {}) {
  const dirs = (env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : delimiter).filter(Boolean);
  const exts = platform === "win32" ? (env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""];
  const found = [];
  for (const d of dirs) {
    for (const e of exts) {
      const p = join(d, name + e.toLowerCase());
      if (exists(p) && !found.includes(p)) found.push(p);
    }
  }
  return found;
}

/** The Microsoft Store's stand-in python.exe: an alias in WindowsApps that opens the Store when no Store Python is
 * installed. A real Store install keeps its alias there too, beside a PythonSoftwareFoundation.Python.3.* package. */
export function isStoreStub(path, { platform = process.platform, readdir = readdirSync } = {}) {
  if (platform !== "win32") return false;
  const dir = dirname(path);
  if (basename(dir).toLowerCase() !== "windowsapps") return false;
  try {
    return !readdir(dir).some((n) => n.startsWith("PythonSoftwareFoundation.Python.3"));
  } catch {
    return true;
  }
}

function probeVersion(cmd, args) {
  const r = spawnSync(cmd, [...args, "-c", "import sys; print('%d.%d' % sys.version_info[:2])"], {
    encoding: "utf8",
    timeout: 20000,
    windowsHide: true,
  });
  if (r.status !== 0 || !r.stdout) return null;
  const m = /^(\d+)\.(\d+)/.exec(r.stdout.trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** The first Python 3.9 or later: python3, then python, then (Windows) the py launcher. Never the Store stub. */
export function findPython({
  platform = process.platform,
  env = process.env,
  exists = existsSync,
  readdir = readdirSync,
  probe = probeVersion,
} = {}) {
  const names = [
    ["python3", []],
    ["python", []],
  ];
  if (platform === "win32") names.push(["py", ["-3"]]);
  for (const [name, args] of names) {
    for (const path of onPath(name, { platform, env, exists })) {
      if (isStoreStub(path, { platform, readdir })) continue;
      const v = probe(path, args);
      if (v && (v[0] > MIN_PYTHON[0] || (v[0] === MIN_PYTHON[0] && v[1] >= MIN_PYTHON[1]))) {
        return { cmd: path, args, version: v.join(".") };
      }
    }
  }
  return null;
}

function hostTriple() {
  const r = spawnSync("rustc", ["-vV"], { encoding: "utf8", windowsHide: true });
  const m = r.status === 0 ? /^host: (\S+)$/m.exec(r.stdout) : null;
  return m ? m[1] : null;
}

function git(args, cwd) {
  return spawnSync("git", args, { cwd, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "inherit"] });
}

/** Check out the pinned Python pack commit in the cache folder. Returns an error message, or null. */
export function checkoutPythonPack(root, dir) {
  let pin;
  try {
    pin = JSON.parse(readFileSync(join(root, PYTHON_PACK_PIN), "utf8"));
  } catch (e) {
    return `cannot read ${PYTHON_PACK_PIN}: ${e.message}`;
  }
  if (!/^[0-9a-f]{40}$/.test(pin.commit ?? "")) return `${PYTHON_PACK_PIN} names no 40 character commit`;
  const full = join(root, dir);
  mkdirSync(full, { recursive: true });
  if (!existsSync(join(full, ".git"))) {
    if (git(["init", "-q"], full).status !== 0) return "git init failed (is Git installed?)";
  }
  git(["remote", "remove", "origin"], full);
  if (git(["remote", "add", "origin", pin.repository], full).status !== 0) return "git remote add failed";
  console.log(`[prepare] python: checking out ${pin.repository} at ${pin.commit.slice(0, 12)}`);
  if (git(["fetch", "-q", "--depth", "1", "origin", pin.commit], full).status !== 0) {
    return `could not fetch ${pin.commit} from ${pin.repository}`;
  }
  if (git(["checkout", "-q", "--force", "FETCH_HEAD"], full).status !== 0) return "git checkout failed";
  // A commit id names its content, so the checkout is the pinned one once HEAD is that id.
  const head = git(["rev-parse", "HEAD"], full).stdout.trim();
  return head === pin.commit ? null : `the checkout is at ${head}, not the pinned ${pin.commit}`;
}

/** Put the pack's fetched toolchain where the bundle takes it: moved out of our own checkout, copied from another. */
export function placeToolchain(root, pack) {
  const src = resolve(root, pack.dir, "packs", "python", "toolchain");
  const dest = join(root, "src-tauri", "toolchains", "python");
  if (!existsSync(src)) return `${src} does not exist after tools/fetch-python.py`;
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dirname(dest), { recursive: true });
  if (pack.own) {
    try {
      renameSync(src, dest);
      return null;
    } catch {
      // another file system: copy below, then remove
    }
  }
  cpSync(src, dest, { recursive: true, verbatimSymlinks: true });
  if (pack.own) rmSync(src, { recursive: true, force: true });
  return null;
}

/** Run what is missing or out of date. Returns the exit code. */
export function prepare({
  root = APP,
  force = false,
  platform = process.platform,
  triple = hostTriple(),
  env = process.env,
} = {}) {
  if (!triple) {
    console.error(
      "[prepare] Rust is needed to build the app. Install it from https://rustup.rs and run the build again.",
    );
    return 1;
  }
  let python = null;
  for (const step of steps(platform, triple, env)) {
    if (!force && isCurrent(root, step)) {
      console.log(`[prepare] ${step.name}: present and current, skipped`);
      continue;
    }
    let cmd = "bash";
    let args = [];
    if (step.runner === "python") {
      python ??= findPython({ platform });
      if (!python) {
        console.error(NO_PYTHON);
        return 1;
      }
      ({ cmd, args } = python);
    }
    if (step.pack?.own) {
      const problem = checkoutPythonPack(root, step.pack.dir);
      if (problem) {
        console.error(`[prepare] ${step.name}: ${problem}`);
        return 1;
      }
    }
    const cwd = step.pack ? resolve(root, step.pack.dir) : root;
    console.log(`[prepare] ${step.name}: running ${step.script}${step.pack ? ` in ${cwd}` : ""}`);
    const r = spawnSync(cmd, [...args, step.script], { cwd, stdio: "inherit", windowsHide: true });
    if (r.status !== 0) {
      console.error(`[prepare] ${step.name}: ${step.script} failed (exit ${r.status ?? r.signal})`);
      return 1;
    }
    if (step.pack) {
      const problem = placeToolchain(root, step.pack);
      if (problem) {
        console.error(`[prepare] ${step.name}: ${problem}`);
        return 1;
      }
    }
    const missing = step.outputs.filter((o) => !existsSync(join(root, o)));
    if (missing.length) {
      console.error(`[prepare] ${step.name}: ${step.script} finished but did not write ${missing.join(", ")}`);
      return 1;
    }
    writeStamp(root, step);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(prepare({ force: process.argv.includes("--force") }));
}
