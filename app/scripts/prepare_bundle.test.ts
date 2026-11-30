import { describe, it, expect, afterAll, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
  lstatSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  APP,
  NO_PYTHON,
  PYTHON_PACK_PIN,
  placeToolchain,
  findPython,
  fingerprint,
  isCurrent,
  isStoreStub,
  onPath,
  prepare,
  steps,
  writeStamp,
} from "./prepare-bundle.mjs";

// scripts/prepare-bundle.mjs: what `tauri dev` and `tauri build` fetch or build first, when a step is skipped, and
// which Python runs the fetch scripts. Each test works in its own temp folder, never in the real src-tauri.

const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
function root() {
  const r = mkdtempSync(join(tmpdir(), "jm-prepare-"));
  roots.push(r);
  return r;
}
function put(r: string, rel: string, text: string) {
  mkdirSync(dirname(join(r, rel)), { recursive: true });
  writeFileSync(join(r, rel), text);
}

describe("the steps", () => {
  it("are the sidecar and the embedder on Linux, plus the cage on Windows and the launcher on macOS", () => {
    expect(steps("linux", "x86_64-unknown-linux-gnu").map((s) => s.name)).toEqual(["sidecar", "embedder", "python"]);
    const win = steps("win32", "x86_64-pc-windows-msvc");
    expect(win.map((s) => s.name)).toEqual(["sidecar", "embedder", "python", "wincage"]);
    expect(win[0].outputs).toEqual(["src-tauri/bin/llama-server-x86_64-pc-windows-msvc.exe"]);
    expect(win[2].outputs).toEqual(["src-tauri/toolchains/python/x86_64-pc-windows-msvc/python.exe"]);
    expect(win[3].outputs).toEqual(["src-tauri/bin/wincage-x86_64-pc-windows-msvc.exe"]);
    const mac = steps("darwin", "aarch64-apple-darwin");
    expect(mac.map((s) => s.name)).toEqual(["sidecar", "embedder", "python", "mac-launcher"]);
    expect(mac[2].outputs).toEqual(["src-tauri/toolchains/python/aarch64-apple-darwin/bin/python3"]);
    expect(mac[3].runner).toBe("bash");
  });

  it("run the Python scripts that stay the source of truth", () => {
    expect(steps("linux", "t").map((s) => s.script)).toEqual([
      "scripts/fetch-sidecar.py",
      "scripts/fetch-embedder.py",
      "tools/fetch-python.py",
    ]);
  });

  it("pin only the Python pack commit, whose own fetch-python.py pins the interpreter", () => {
    const pin = JSON.parse(readFileSync(join(APP, PYTHON_PACK_PIN), "utf8"));
    expect(pin.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(pin.repository).toMatch(/Journeyman-pack-python/);
    const own = steps("linux", "t", {})[2];
    expect(own.pack).toEqual({ dir: join("src-tauri", ".prepare", "python-pack"), own: true });
    expect(own.inputs).toEqual([PYTHON_PACK_PIN]);
    const given = steps("linux", "t", { JOURNEYMAN_PYTHON_PACK_DIR: "/w/pack-python" })[2];
    expect(given.pack).toEqual({ dir: "/w/pack-python", own: false });
  });
});

describe("a step is current", () => {
  const embedder = steps("linux", "t")[1];
  function withEmbedder() {
    const r = root();
    put(r, "scripts/fetch-embedder.py", "v1");
    for (const o of embedder.outputs) put(r, o, "weights");
    return r;
  }

  it("only once a stamp records the inputs its outputs came from", () => {
    const r = withEmbedder();
    expect(isCurrent(r, embedder)).toBe(false);
    writeStamp(r, embedder);
    expect(isCurrent(r, embedder)).toBe(true);
  });

  it("no longer when its script changes", () => {
    const r = withEmbedder();
    writeStamp(r, embedder);
    put(r, "scripts/fetch-embedder.py", "v2");
    expect(isCurrent(r, embedder)).toBe(false);
  });

  it("no longer when the helper its script shares with the other fetch scripts changes", () => {
    const r = withEmbedder();
    put(r, "scripts/fetch_common.py", "v1");
    writeStamp(r, embedder);
    expect(isCurrent(r, embedder)).toBe(true);
    put(r, "scripts/fetch_common.py", "v2");
    expect(isCurrent(r, embedder)).toBe(false);
  });

  it("not when an output is missing or empty, as CI's placeholders are", () => {
    const r = withEmbedder();
    writeStamp(r, embedder);
    put(r, embedder.outputs[0], "");
    expect(isCurrent(r, embedder)).toBe(false);
    rmSync(join(r, embedder.outputs[0]));
    expect(isCurrent(r, embedder)).toBe(false);
  });

  it("follows every source file of a built program but not its target folder", () => {
    const r = root();
    const cage = steps("win32", "t")[3];
    put(r, "scripts/build-wincage.py", "s");
    put(r, "src-tauri/Cargo.lock", "l");
    put(r, "src-tauri/wincage/src/main.rs", "fn main() {}");
    const before = fingerprint(r, cage);
    put(r, "src-tauri/wincage/target/release/x", "build output");
    expect(fingerprint(r, cage)).toBe(before);
    put(r, "src-tauri/wincage/src/main.rs", "fn main() { }");
    expect(fingerprint(r, cage)).not.toBe(before);
  });
});

describe("finding Python", () => {
  const unix = (files: string[], versions: Record<string, [number, number] | null>) => ({
    platform: "linux",
    env: { PATH: "/a:/b" },
    exists: (p: string) => files.includes(p),
    probe: (p: string) => versions[p] ?? null,
  });

  it("takes python3 first, then python", () => {
    expect(findPython(unix(["/a/python3", "/b/python"], { "/a/python3": [3, 12], "/b/python": [3, 11] }))?.cmd).toBe(
      "/a/python3",
    );
    expect(findPython(unix(["/b/python"], { "/b/python": [3, 11] }))?.cmd).toBe("/b/python");
  });

  it("passes over one older than 3.9 and one that does not run", () => {
    const found = findPython(
      unix(["/a/python3", "/b/python3", "/b/python"], {
        "/a/python3": [3, 8],
        "/b/python3": null,
        "/b/python": [3, 9],
      }),
    );
    expect(found).toMatchObject({ cmd: "/b/python", version: "3.9" });
    expect(findPython(unix(["/a/python3"], { "/a/python3": [2, 7] }))).toBeNull();
  });

  it("never picks the Microsoft Store stub on Windows, and never runs it", () => {
    const stub = "/Users/me/AppData/Local/Microsoft/WindowsApps";
    const probe = vi.fn((p: string) => (p.startsWith(stub) ? [3, 12] : p === "/Python312/python.exe" ? [3, 12] : null));
    const found = findPython({
      platform: "win32",
      env: { PATH: `${stub};/Python312`, PATHEXT: ".EXE" },
      exists: (p: string) => [`${stub}/python3.exe`, `${stub}/python.exe`, "/Python312/python.exe"].includes(p),
      readdir: () => ["python.exe", "python3.exe"],
      probe,
    });
    expect(found?.cmd).toBe("/Python312/python.exe");
    expect(probe.mock.calls.some(([p]) => p.startsWith(stub))).toBe(false);
  });

  it("accepts a real Store install, and falls back to the py launcher on Windows", () => {
    const apps = "/Local/Microsoft/WindowsApps";
    expect(
      isStoreStub(`${apps}/python.exe`, {
        platform: "win32",
        readdir: () => ["python.exe", "PythonSoftwareFoundation.Python.3.12_qbz5n2kfra8p0"],
      }),
    ).toBe(false);
    expect(isStoreStub("/usr/bin/python3", { platform: "linux" })).toBe(false);
    const found = findPython({
      platform: "win32",
      env: { PATH: "/Windows", PATHEXT: ".EXE" },
      exists: (p: string) => p === "/Windows/py.exe",
      readdir: () => [],
      probe: (p: string, args: string[]) => (p === "/Windows/py.exe" && args[0] === "-3" ? [3, 13] : null),
    });
    expect(found).toMatchObject({ cmd: "/Windows/py.exe", args: ["-3"] });
  });

  it("lists every match on PATH in order", () => {
    expect(onPath("python3", { platform: "linux", env: { PATH: "/x:/y" }, exists: () => true })).toEqual([
      "/x/python3",
      "/y/python3",
    ]);
  });
});

describe("prepare", () => {
  // A copy of the layout with fetch scripts that only write their outputs, run by the real python3 on PATH.
  function fakeApp() {
    const r = root();
    put(
      r,
      "scripts/fetch-sidecar.py",
      "import os\nos.makedirs('src-tauri/bin', exist_ok=True)\nopen('src-tauri/bin/llama-server-t', 'w').write('x')\n",
    );
    put(
      r,
      "scripts/fetch-embedder.py",
      "import os\nos.makedirs('src-tauri/embedder', exist_ok=True)\nfor n in ('model.safetensors', 'tokenizer.json', 'config.json'):\n    open('src-tauri/embedder/' + n, 'w').write('x')\n",
    );
    // A pack checkout given by JOURNEYMAN_PYTHON_PACK_DIR, whose fetch-python.py writes a toolchain with a symlink.
    const pack = join(r, "pack");
    put(
      pack,
      "tools/fetch-python.py",
      "import os\nd = 'packs/python/toolchain/t/bin'\nos.makedirs(d, exist_ok=True)\nopen(d + '/python3.15', 'w').write('py')\n" +
        "os.path.lexists(d + '/python3') or os.symlink('python3.15', d + '/python3')\n",
    );
    return { r, env: { JOURNEYMAN_PYTHON_PACK_DIR: pack } };
  }

  it("runs each step once, then skips it while its inputs are unchanged", () => {
    const { r, env } = fakeApp();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(prepare({ root: r, platform: "linux", triple: "t", env })).toBe(0);
    expect(existsSync(join(r, "src-tauri/bin/llama-server-t"))).toBe(true);
    expect(lstatSync(join(r, "src-tauri/toolchains/python/t/bin/python3")).isSymbolicLink()).toBe(true);
    // A checkout someone else gave is copied from and left whole.
    expect(existsSync(join(env.JOURNEYMAN_PYTHON_PACK_DIR, "packs/python/toolchain/t/bin/python3.15"))).toBe(true);
    expect(existsSync(join(r, "src-tauri/.prepare/embedder.json"))).toBe(true);
    expect(log.mock.calls.flat().join("\n")).toContain("sidecar: running scripts/fetch-sidecar.py");
    log.mockClear();
    expect(prepare({ root: r, platform: "linux", triple: "t", env })).toBe(0);
    expect(log.mock.calls.flat().join("\n")).toContain("sidecar: present and current, skipped");
    expect(log.mock.calls.flat().join("\n")).toContain("python: present and current, skipped");
    log.mockRestore();
  });

  it("fails when a script fails or writes nothing, and leaves no stamp", () => {
    const { r, env } = fakeApp();
    put(r, "scripts/fetch-sidecar.py", "import sys\nsys.exit(3)\n");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(prepare({ root: r, platform: "linux", triple: "t", env })).toBe(1);
    expect(existsSync(join(r, "src-tauri/.prepare/sidecar.json"))).toBe(false);
    put(r, "scripts/fetch-sidecar.py", "pass\n");
    expect(prepare({ root: r, platform: "linux", triple: "t", env })).toBe(1);
    expect(err.mock.calls.flat().join("\n")).toContain("did not write src-tauri/bin/llama-server-t");
    err.mockRestore();
    log.mockRestore();
  });

  it("moves the toolchain out of its own checkout and replaces an older one", () => {
    const r = root();
    put(r, "cache/packs/python/toolchain/t/bin/python3.15", "new");
    symlinkSync("python3.15", join(r, "cache/packs/python/toolchain/t/bin/python3"));
    put(r, "src-tauri/toolchains/python/old/stale", "old");
    expect(placeToolchain(r, { dir: "cache", own: true })).toBeNull();
    expect(existsSync(join(r, "src-tauri/toolchains/python/old"))).toBe(false);
    expect(lstatSync(join(r, "src-tauri/toolchains/python/t/bin/python3")).isSymbolicLink()).toBe(true);
    expect(existsSync(join(r, "cache/packs/python/toolchain"))).toBe(false);
    expect(placeToolchain(r, { dir: "cache", own: true })).toMatch(/does not exist/);
  });

  it("says in one line to install Python when none is found", () => {
    expect(NO_PYTHON).toContain("Python 3.9 or later");
    expect(NO_PYTHON.includes("\n")).toBe(false);
  });
});
