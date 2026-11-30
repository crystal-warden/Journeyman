import { describe, expect, it } from "vitest";
import { canonicalize, contentCanonicalize, hashRecord, GENESIS, type SessionRecord } from "./chain";
import { sha256Hex } from "../utils/sha256";
import vectors from "./__fixtures__/chain_vectors.json";

/**
 * The vectors the Rust ledger (src-tauri/src/ledger) is tested against: canonical text, hash and
 * contentId for records whose strings exercise JSON escaping (quotes, backslashes, controls,
 * non-ASCII, astral characters) and whose optional fields are absent, null-equivalent or set.
 * Both implementations must produce these bytes, or a record written by one stops verifying in
 * the other. The fixture is generated from this file's INPUTS; if the canonical form ever changes
 * on purpose, replace the fixture with the computed vectors (printed in the failure's diff), and
 * every stored record then needs a migration, so it should not.
 */
type Vector = {
  record: Omit<SessionRecord, "hash">;
  canonical: string;
  content: string;
  hash: string;
  contentId: string;
};

const INPUTS: Omit<SessionRecord, "hash">[] = [
  {
    seq: 0,
    started: 1760000000000,
    ended: 1760000060000,
    chapterId: "rust-book@0.9.0-alpha/ch01-03",
    flowHash: "f".repeat(64),
    events: [],
    prevHash: GENESIS,
  },
  {
    seq: 1,
    started: 1760000100000,
    ended: 1760000200500,
    chapterId: "ch03-02",
    flowHash: "abc",
    events: [
      { kind: "compile_ok", t: 1760000100000 },
      {
        kind: "quiz_graded",
        t: 1760000150000,
        chapterId: "ch03-02",
        detail: "q3:right",
      },
      {
        kind: "workspace_commit",
        t: 1760000200500,
        artifactHash: "0".repeat(64),
        detail: 'msg "quoted" \\ back\nslash\ttab \u0001 ctrl \u007f del',
      },
    ],
    prevHash: "1".repeat(64),
  },
  {
    seq: 2,
    started: 1760000300000,
    ended: 1760000300000,
    chapterId: "café — naïve ünïcode ✓ 🦀",
    flowHash: "</script> & 'apos'    ",
    events: [{ kind: "flow_step", t: 1760000300000, detail: "émoji 🦀 and 中文" }],
    prevHash: "2".repeat(64),
  },
  {
    // A record the backend witnessed: compile outcomes observed, the lesson step reported.
    seq: 3,
    started: 1760000400000,
    ended: 1760000460000,
    chapterId: "rust-book@0.9.0-alpha:ch17-01",
    flowHash: "e".repeat(64),
    events: [
      {
        kind: "flow_step",
        t: 1760000400000,
        detail: "write",
        source: "reported",
      },
      {
        kind: "compile_failed",
        t: 1760000430000,
        detail: "test",
        source: "observed",
      },
      {
        kind: "compile_ok",
        t: 1760000460000,
        detail: "test",
        source: "observed",
      },
    ],
    prevHash: "3".repeat(64),
  },
];

async function compute(record: Omit<SessionRecord, "hash">): Promise<Vector> {
  const content = contentCanonicalize(record);
  return {
    record,
    canonical: canonicalize(record),
    content,
    hash: await hashRecord(record),
    contentId: await sha256Hex(content),
  };
}

describe("ledger canonical vectors (shared with the Rust ledger)", () => {
  it("match the TypeScript canonical form", async () => {
    const computed = await Promise.all(INPUTS.map(compute));
    expect(computed).toEqual(vectors as Vector[]);
  });
});
