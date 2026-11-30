import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { validPackId as tsValid } from "../src/content/packLoader";
// @ts-expect-error: a plain .mjs script with no type declarations.
import { validPackId as mjsValid } from "./validate_pack.mjs";

// The pack id rule lives in five places (the app's Rust `valid_pack_id`, the webview's `validPackId`, validate_pack.mjs,
// gen-pack-index.py and pack-id.sh, which place-pack.sh sources before it removes anything). They drifted: the Python
// copy refused a leading `.`, the others did not, and the shell alone refused a leading `-`. One table holds them to one
// rule; the Rust suite runs the same table (workspace/fs_tests.rs).

const HERE = dirname(fileURLToPath(import.meta.url));
const { cases } = JSON.parse(readFileSync(join(HERE, "pack_id_cases.json"), "utf8")) as {
  cases: { id: string; valid: boolean; why: string }[];
};
const expected = cases.map((c) => c.valid);
const PY = process.platform === "win32" ? "python" : "python3";

describe("the pack id rule is one rule in every copy", () => {
  it("the table covers real and example pack ids and both kinds of answer", () => {
    for (const id of ["python", "rust-book", "prismpath", "example", "example-pack"]) {
      expect(cases.find((c) => c.id === id)?.valid, id).toBe(true);
    }
    expect(expected).toContain(false);
  });

  it("the webview's validPackId", () => {
    expect(cases.map((c) => tsValid(c.id))).toEqual(expected);
  });

  it("validate_pack.mjs", () => {
    expect(cases.map((c) => mjsValid(c.id))).toEqual(expected);
  });

  it("gen-pack-index.py", () => {
    const script = [
      "import importlib.util, json, sys",
      "spec = importlib.util.spec_from_file_location('gen_pack_index', sys.argv[1])",
      "m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)",
      "print(json.dumps([m.valid_pack_id(c['id']) for c in json.load(open(sys.argv[2], encoding='utf-8'))['cases']]))",
    ].join("\n");
    const r = spawnSync(PY, ["-c", script, join(HERE, "gen-pack-index.py"), join(HERE, "pack_id_cases.json")], {
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual(expected);
  });

  it("pack-id.sh, as place-pack.sh uses it", () => {
    const script = `. "$1"; shift; for id in "$@"; do if valid_pack_id "$id"; then echo true; else echo false; fi; done`;
    const r = spawnSync("bash", ["-c", script, "bash", join(HERE, "pack-id.sh"), ...cases.map((c) => c.id)], {
      encoding: "utf8",
    });
    expect(r.status, r.stderr).toBe(0);
    expect(
      r.stdout
        .trim()
        .split("\n")
        .map((s) => s === "true"),
    ).toEqual(expected);
  });
});
