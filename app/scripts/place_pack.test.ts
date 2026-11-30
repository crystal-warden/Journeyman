import { describe, it, expect, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

// `npm run pack:place -- <pack> --install` (scripts/place-pack.sh + install_placed_manifest.mjs): the developer's
// deliberate attestation of a placed pack. Each test runs the real script from a copy of the scripts in a temp
// checkout, with HOME, XDG_DATA_HOME and APPDATA in the same temp dir, so nothing reaches the real checkout's
// public/packs or any real app data folder.

const HERE = dirname(fileURLToPath(import.meta.url));
const roots: string[] = [];
afterAll(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

const sha = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const REAL = JSON.parse(readFileSync(join(HERE, "..", "src-tauri", "tauri.conf.json"), "utf8")).identifier as string;
const QA = "com.crystalwarden.journeyman.qa";

interface Env {
  base: string;
  checkout: string;
  data: string;
  pack: string;
}

/** A temp checkout (app/scripts + tauri.conf.json), a temp data folder, and a valid host-mode pack `mini`. */
function setup(manifestEdit?: (m: Record<string, unknown>) => void): Env {
  const base = mkdtempSync(join(tmpdir(), "jm-place-"));
  roots.push(base);
  const checkout = join(base, "app");
  mkdirSync(join(checkout, "scripts"), { recursive: true });
  mkdirSync(join(checkout, "src-tauri"), { recursive: true });
  for (const f of [
    "place-pack.sh",
    "pack-id.sh",
    "install_placed_manifest.mjs",
    "validate_pack.mjs",
    "gen-pack-index.py",
  ]) {
    copyFileSync(join(HERE, f), join(checkout, "scripts", f));
  }
  copyFileSync(join(HERE, "..", "src-tauri", "tauri.conf.json"), join(checkout, "src-tauri", "tauri.conf.json"));
  const data = join(base, "data");
  mkdirSync(data);
  const pack = join(base, "src", "mini");
  const starter = "def main():\n    pass\n";
  const manifest: Record<string, unknown> = {
    format: "journeyman-pack/1",
    id: "mini",
    name: "Mini",
    version: "0.1.0",
    files: {
      corpus: "corpus.json",
      content_bank: "content_bank.json",
      worklists: "worklists.json",
      lessons_dir: "lessons/",
      portfolio: "portfolio/index.json",
    },
    counts: { chapters: 1, teachable: 1, reading_only: 0, lessons: 1 },
    toolchain: { id: "mini-1", kind: "python", sandbox: { mode: "host" } },
  };
  manifestEdit?.(manifest);
  const files: Record<string, string | object> = {
    "manifest.json": manifest,
    "corpus.json": [{ id: "ch01", title: "One", content: "first", raw_markdown: "first" }],
    "content_bank.json": { ch01: { title: "One", quizzes: [{ question: "q", correct: "a", distractors: ["b"] }] } },
    "worklists.json": { teachable: ["ch01"], readingOnly: [] },
    "lessons/ch01.md": "---\nname: ch01\nstart: a\n---\n\n## a\nHello.\n",
    "portfolio/files/main.py": starter,
    "portfolio/index.json": {
      format: "journeyman-portfolio/1",
      lessons: {
        ch01: [{ path: "main.py", source: "portfolio/files/main.py", sha256: sha(starter), mode: "starter" }],
      },
      checkpoints: {},
    },
  };
  for (const [rel, v] of Object.entries(files)) {
    const full = join(pack, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, typeof v === "string" ? v : JSON.stringify(v, null, 2));
  }
  return { base, checkout, data, pack };
}

/** Runs the script the way `npm run pack:place -- ...` does, with every OS data location inside the temp dir. */
function place(e: Env, ...args: string[]) {
  const r = spawnSync("bash", [join(e.checkout, "scripts", "place-pack.sh"), e.pack, ...args], {
    encoding: "utf8",
    env: { ...process.env, HOME: join(e.base, "home"), XDG_DATA_HOME: e.data, APPDATA: e.data },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** Every file under `dir`, relative to it. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => relative(dir, join(d.parentPath, d.name)));
}

// The developer's attestation lives outside `packs/`, which every start checks against kept signatures.
const qaManifest = (e: Env) => join(e.data, QA, "attested", "mini", "manifest.json");
const legacyManifest = (e: Env) => join(e.data, QA, "packs", "mini", "manifest.json");

describe("pack:place without --install", () => {
  it("places the pack and writes nothing to any app data folder", () => {
    const e = setup();
    const r = place(e);
    expect(r.code, r.out).toBe(0);
    expect(existsSync(join(e.checkout, "public", "packs", "mini", "manifest.json"))).toBe(true);
    expect(filesUnder(e.data)).toEqual([]);
    expect(filesUnder(join(e.base, "home"))).toEqual([]);
    expect(r.out).not.toContain("attested");
  });

  it("refuses --identity without --install, and writes nothing", () => {
    const e = setup();
    expect(place(e, "--identity", QA).code).toBe(2);
    expect(filesUnder(e.data)).toEqual([]);
  });
});

describe("pack:place --install", () => {
  it("writes exactly one file, the manifest's own bytes, at <app data>/attested/<id>/manifest.json of the QA identity", () => {
    const e = setup();
    const r = place(e, "--install");
    expect(r.code, r.out).toBe(0);
    expect(filesUnder(e.data)).toEqual([join(QA, "attested", "mini", "manifest.json")]);
    expect(existsSync(join(e.data, QA, "packs"))).toBe(false);
    expect(readFileSync(qaManifest(e))).toEqual(readFileSync(join(e.pack, "manifest.json")));
    expect(r.out).toContain(`attested pack 'mini', sandbox mode host, for ${QA}: wrote ${qaManifest(e)}`);
    expect(existsSync(join(e.checkout, "public", "packs", "mini", "manifest.json"))).toBe(true);
  });

  it("writes for the identity --identity names", () => {
    const e = setup();
    const r = place(e, "--install", "--identity", "com.example.journeyman.test");
    expect(r.code, r.out).toBe(0);
    expect(filesUnder(e.data)).toEqual([join("com.example.journeyman.test", "attested", "mini", "manifest.json")]);
  });

  it("writes for the developer's real app only when --identity names it, and says so", () => {
    const e = setup();
    const r = place(e, "--install", "--identity", REAL);
    expect(r.code, r.out).toBe(0);
    expect(filesUnder(e.data)).toEqual([join(REAL, "attested", "mini", "manifest.json")]);
    expect(r.out).toContain("(the developer's real app)");
  });

  it("refuses a pack that fails validate_pack, and places and writes nothing", () => {
    const e = setup((m) => {
      m.toolchain = { id: "mini-1", kind: "python", sandbox: { mode: "unrestricted" } };
    });
    const r = place(e, "--install");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("fails validate_pack");
    expect(filesUnder(e.data)).toEqual([]);
    expect(existsSync(join(e.checkout, "public", "packs", "mini"))).toBe(false);
  });

  it("refuses an identity that is not a bundle identifier", () => {
    const e = setup();
    expect(place(e, "--install", "--identity", "../escape").code).not.toBe(0);
    expect(filesUnder(e.data)).toEqual([]);
    expect(filesUnder(e.base).some((f) => f.startsWith("escape"))).toBe(false);
  });

  it("never overwrites the manifest of a pack installed there", () => {
    const e = setup();
    const installed = join(e.data, QA, "packs", "mini");
    mkdirSync(installed, { recursive: true });
    writeFileSync(join(installed, "manifest.json"), '{"id":"mini","signed":true}');
    writeFileSync(join(installed, "corpus.json"), "[]");
    const r = place(e, "--install");
    expect(r.code).not.toBe(0);
    expect(r.out).toContain("holds an installed pack");
    expect(readFileSync(join(installed, "manifest.json"), "utf8")).toBe('{"id":"mini","signed":true}');
  });
});

describe("pack:place --uninstall", () => {
  it("removes an attestation left at the old place, packs/<id>/manifest.json alone", () => {
    const e = setup();
    mkdirSync(dirname(legacyManifest(e)), { recursive: true });
    copyFileSync(join(e.pack, "manifest.json"), legacyManifest(e));
    const r = place(e, "--uninstall");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`removed the old attestation of pack 'mini' for ${QA}: ${legacyManifest(e)}`);
    expect(filesUnder(e.data)).toEqual([]);
    expect(existsSync(dirname(legacyManifest(e)))).toBe(false);
  });

  it("--install moves an old-place attestation to the new place", () => {
    const e = setup();
    mkdirSync(dirname(legacyManifest(e)), { recursive: true });
    copyFileSync(join(e.pack, "manifest.json"), legacyManifest(e));
    const r = place(e, "--install");
    expect(r.code, r.out).toBe(0);
    expect(filesUnder(e.data)).toEqual([join(QA, "attested", "mini", "manifest.json")]);
  });

  it("removes exactly the file --install wrote, and places nothing", () => {
    const e = setup();
    expect(place(e, "--install").code).toBe(0);
    rmSync(join(e.checkout, "public"), { recursive: true });
    writeFileSync(join(e.data, "keep.txt"), "x");
    const r = place(e, "--uninstall");
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`removed the attestation of pack 'mini' for ${QA}: ${qaManifest(e)}`);
    expect(filesUnder(e.data)).toEqual(["keep.txt"]);
    expect(existsSync(join(e.checkout, "public"))).toBe(false);
  });
});

describe("pack:place with a manifest id that is not a pack id", () => {
  // place-pack.sh builds public/packs/<id> and src-tauri/toolchains/<id> from the manifest's id and removes both first:
  // an id of `../..` named the checkout itself. The id is checked (as validPackId checks it) before anything is removed.
  for (const bad of ["../..", "a/b", "..", ".", "_x", "", "-rf"]) {
    it(`refuses id ${JSON.stringify(bad)} and removes nothing`, () => {
      const e = setup((m) => {
        m.id = bad;
      });
      mkdirSync(join(e.pack, "toolchain", "x86"), { recursive: true });
      writeFileSync(join(e.pack, "toolchain", "x86", "bin"), "tc");
      const sentinels = [
        join(e.checkout, "keep.txt"),
        join(e.checkout, "public", "packs", "keep.txt"),
        join(e.checkout, "src-tauri", "toolchains", "keep.txt"),
        join(e.checkout, "public", "packs", "a", "b", "keep.txt"),
      ];
      for (const s of sentinels) {
        mkdirSync(dirname(s), { recursive: true });
        writeFileSync(s, "x");
      }
      const r = place(e);
      expect(r.code, r.out).not.toBe(0);
      expect(r.out).toContain("not a valid pack id");
      for (const s of sentinels) expect(existsSync(s), s).toBe(true);
      expect(existsSync(join(e.checkout, "scripts", "place-pack.sh"))).toBe(true);
      expect(filesUnder(join(e.checkout, "public", "packs")).sort()).toEqual(
        [join("a", "b", "keep.txt"), "keep.txt"].sort(),
      );
    });
  }
});
