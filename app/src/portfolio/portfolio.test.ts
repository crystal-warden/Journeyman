import { describe, expect, it } from "vitest";
import { sha256Hex } from "../utils/sha256";
import {
  decodeKeepingBom,
  describeReport,
  fetchPortfolioFiles,
  gatePaths,
  lessonEntries,
  parsePortfolioIndex,
  retiredPaths,
} from "./portfolio";

const SHA = "a".repeat(64);
const gate = {
  path: "receive/tests/gate_ch02.rs",
  source: "portfolio/ch02/gate_ch02.rs",
  sha256: SHA,
  mode: "gate" as const,
};
const starter = {
  path: "receive/src/main.rs",
  source: "portfolio/ch02/main.rs",
  sha256: SHA,
  mode: "starter" as const,
};
const reference = {
  path: "qc-core/src/lib.rs",
  source: "portfolio/act1/lib.rs",
  sha256: SHA,
  mode: "reference" as const,
};

const valid = {
  format: "journeyman-portfolio/1",
  lessons: { "ch02-00-guessing-game-tutorial": [gate, starter] },
  checkpoints: { act1: { title: "End of Act I", files: [reference] } },
};

describe("portfolio index", () => {
  it("accepts a well-formed index", () => {
    const idx = parsePortfolioIndex(valid);
    expect(idx).not.toBeNull();
    expect(lessonEntries(idx, "ch02-00-guessing-game-tutorial")).toHaveLength(2);
    expect(lessonEntries(idx, "ch02-00-guessing-game-tutorial", ["gate"])).toEqual([gate]);
    expect(gatePaths(idx, "ch02-00-guessing-game-tutorial")).toEqual(new Set([gate.path]));
    expect(lessonEntries(idx, "ch99-unknown")).toEqual([]);
    // An index without `retired` (older packs) retires nothing.
    expect(retiredPaths(idx, "ch02-00-guessing-game-tutorial")).toEqual([]);
  });

  it("carries each lesson's retired test files", () => {
    const idx = parsePortfolioIndex({
      ...valid,
      retired: { "ch02-00-guessing-game-tutorial": ["receive/tests/gate_ch01.rs"] },
    });
    expect(retiredPaths(idx, "ch02-00-guessing-game-tutorial")).toEqual(["receive/tests/gate_ch01.rs"]);
    expect(parsePortfolioIndex({ ...valid, retired: { x: [""] } })).toBeNull();
    expect(parsePortfolioIndex({ ...valid, retired: { x: "gates/test_a.py" } })).toBeNull();
  });

  it("refuses the index whole when anything is malformed", () => {
    expect(parsePortfolioIndex({ ...valid, format: "other" })).toBeNull();
    // A reference file inside a lesson would bypass the explicit adopt step.
    expect(parsePortfolioIndex({ ...valid, lessons: { x: [reference] } })).toBeNull();
    // A gate inside a checkpoint is not a reference.
    expect(parsePortfolioIndex({ ...valid, checkpoints: { a: { title: "t", files: [gate] } } })).toBeNull();
    expect(parsePortfolioIndex({ ...valid, lessons: { x: [{ ...gate, sha256: "nothex" }] } })).toBeNull();
    expect(parsePortfolioIndex({ ...valid, lessons: { x: [{ ...gate, source: "../../etc/passwd" }] } })).toBeNull();
    expect(parsePortfolioIndex(null)).toBeNull();
  });

  it("fetches bytes from the pack base url with each entry's mode and digest", async () => {
    const seen: string[] = [];
    const files = await fetchPortfolioFiles("/packs/rust-book", [gate], async (url) => {
      seen.push(url);
      return "fn main() {}\n";
    });
    expect(seen).toEqual(["/packs/rust-book/portfolio/ch02/gate_ch02.rs"]);
    expect(files[0]).toEqual({ path: gate.path, content: "fn main() {}\n", sha256: SHA, mode: "gate" });
  });

  it("describes only what changed", () => {
    expect(describeReport({ created: [], restored: [], archived: [], unchanged: ["a"], retired: [] })).toEqual([]);
    const lines = describeReport({
      created: ["b"],
      restored: ["a"],
      archived: ["archive/x/a"],
      unchanged: [],
      retired: ["gates/test_old.py"],
    });
    expect(lines[0]).toContain("restored a");
    expect(lines[3]).toContain("removed gates/test_old.py");
    expect(lines).toHaveLength(4);
  });
});

describe("portfolio file bytes", () => {
  it("keeps a byte-order mark, so a file that carries one still matches its sha256", async () => {
    // The Python pack's exports start with a BOM, as a spreadsheet writes them (2026-10-13).
    const bytes = new TextEncoder().encode("\uFEFFlot,supplier\nN2001,ACME\n");
    const text = decodeKeepingBom(bytes.buffer as ArrayBuffer);
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(await sha256Hex(text)).toBe(await sha256Hex("\uFEFFlot,supplier\nN2001,ACME\n"));
    // What Response.text() does, for contrast: the mark is gone.
    expect(await new Response(bytes).text()).toBe("lot,supplier\nN2001,ACME\n");
  });
});
