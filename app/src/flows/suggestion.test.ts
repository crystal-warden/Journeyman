import { describe, it, expect } from "vitest";
import { lockedRoute } from "../prismpath/prismpath.mjs";
import {
  decodeVec,
  fingerprintMatches,
  lessonFlowHash,
  lockDetours,
  semanticLessonsStatus,
  type LessonLock,
} from "./lock";
import { sha256Hex } from "../utils/sha256";
import { suggestFloor, suggestSemantic, type DetourCorpus } from "./suggestion";

/** base64 little-endian float32 — the lockfile encoding, for building synthetic locks. */
function enc(arr: number[]): string {
  const bytes = new Uint8Array(new Float32Array(arr).buffer);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** A tiny 3-dim lock: detour "a" points +x, "b" points +y, "c" points +z. */
function tinyLock(): LessonLock {
  return {
    version: 1,
    lesson: "t",
    embedder: { id: "test", probe: "probe", probe_vec: enc([1, 0, 0]) },
    conditions: { a: enc([1, 0, 0]), b: enc([0, 1, 0]), c: enc([0, 0, 1]) },
    centroids: {
      a: { vec: enc([1, 0, 0]), n: 3 },
      b: { vec: enc([0, 1, 0]), n: 3 },
      c: { vec: enc([0, 0, 1]), n: 3 },
    },
  };
}

describe("decodeVec", () => {
  it("round-trips a base64 LE float32 vector", () => {
    const v = decodeVec(enc([1, -2.5, 0.25, 100]));
    expect([...v]).toEqual([1, -2.5, 0.25, 100]);
  });
});

describe("fingerprintMatches — the semantic-tier activation gate", () => {
  it("accepts the device probe that reproduces the pinned vector", () => {
    expect(fingerprintMatches(tinyLock(), [1, 0, 0])).toBe(true);
  });
  it("rejects a device probe that does not (would route wrong)", () => {
    expect(fingerprintMatches(tinyLock(), [0, 1, 0])).toBe(false);
  });
  it("rejects a dimension mismatch outright", () => {
    expect(fingerprintMatches(tinyLock(), [1, 0])).toBe(false);
  });
});

describe("suggestSemantic — via the REAL vendored lockedRoute", () => {
  it("routes to the nearest centroid and reports score + margin", () => {
    const lock = tinyLock();
    const s = suggestSemantic("q", lock, () => [0.9, 0.1, 0], lockedRoute, 0.5);
    expect(s).not.toBeNull();
    expect(s!.detourId).toBe("a");
    expect(s!.via).toBe("locked");
    expect(s!.score).toBeGreaterThan(0.5);
    expect(s!.margin).toBeGreaterThan(0);
    expect(s!.belowFloor).toBe(false);
  });

  it("flags a below-humanFloor route as low-confidence (flag-mode, still returned)", () => {
    // A query between two centroids scores modestly against the winner.
    const s = suggestSemantic("q", tinyLock(), () => [0.5, 0.5, 0], lockedRoute, 0.9);
    expect(s!.belowFloor).toBe(true);
  });

  it("returns null when the lock has no detours (nothing to route)", () => {
    const empty = { ...tinyLock(), centroids: {} };
    expect(suggestSemantic("q", empty, () => [1, 0, 0], lockedRoute)).toBeNull();
  });
});

describe("suggestFloor — lexical lookup, no embedder", () => {
  const corpus: DetourCorpus[] = [
    {
      detourId: "move_detour",
      gloss: "moves",
      questions: ["why cant i use the string after i pass it", "why does this move"],
    },
    {
      detourId: "clone_detour",
      gloss: "clone",
      questions: ["is clone expensive", "when should i clone the vector"],
    },
  ];

  it("ranks the lexically-closest detour first", () => {
    const r = suggestFloor("why did my string move after i pass it", corpus);
    expect(r[0].detourId).toBe("move_detour");
    expect(r[0].score).toBeGreaterThan(0);
  });

  it("surfaces the clone detour for a clone question", () => {
    const r = suggestFloor("is it expensive to clone", corpus);
    expect(r[0].detourId).toBe("clone_detour");
  });

  it("returns nothing for empty or stopword-only text", () => {
    expect(suggestFloor("", corpus)).toEqual([]);
    expect(suggestFloor("how do i", corpus)).toEqual([]);
  });
});

describe("semanticLessonsStatus — the capable-tier activation gate", () => {
  const lock = tinyLock(); // pinned probe is [1,0,0]

  it("is no_lock when the lesson has no lock", () => {
    expect(semanticLessonsStatus(null, ["bge", [1, 0, 0]])).toBe("no_lock");
  });

  it("is no_embedder when the device has none (floor / browser)", () => {
    expect(semanticLessonsStatus(lock, null)).toBe("no_embedder");
  });

  it("is active when the device probe reproduces the pinned fingerprint", () => {
    expect(semanticLessonsStatus(lock, ["bge", [1, 0, 0]])).toBe("active");
  });

  it("is fingerprint_mismatch when a different embedder would route differently", () => {
    expect(semanticLessonsStatus(lock, ["other", [0, 1, 0]])).toBe("fingerprint_mismatch");
  });
});

describe("lessonFlowHash — the ledger's lock-bound flow identity", () => {
  it("is plain sha256(flowText) when there is no lock", async () => {
    expect(await lessonFlowHash("flow", null)).toBe(await sha256Hex("flow"));
  });

  it("binds the lock: sha256(flowText + newline + sha256(lockBytes))", async () => {
    const flow = "## a\nstep\n";
    const lockBytes = '{"version":1}';
    const expected = await sha256Hex(`${flow}\n${await sha256Hex(lockBytes)}`);
    expect(await lessonFlowHash(flow, lockBytes)).toBe(expected);
  });

  it("gives different identities to same prose under different locks", async () => {
    const flow = "## a\nstep\n";
    const h1 = await lessonFlowHash(flow, '{"v":1}');
    const h2 = await lessonFlowHash(flow, '{"v":2}');
    expect(h1).not.toBe(h2);
    expect(h1).not.toBe(await lessonFlowHash(flow, null));
  });
});

describe("lockDetours", () => {
  it("lists the detours the lock routes among", () => {
    expect(lockDetours(tinyLock()).sort()).toEqual(["a", "b", "c"]);
  });
});
