import { describe, it, expect, beforeEach } from "vitest";
import {
  appendSession,
  readForest,
  localLineageId,
  mergeForest,
  verifyForest,
  lineageRoot,
  contentIdOf,
  GENESIS,
  STORAGE_KEY,
  FOREST_KEY,
  type SessionRecord,
  type Forest,
} from "./chain";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;
});

/** A record with an explicit contentId (so merge logic is exercised on controlled ids). */
function rec(contentId: string, started = 0): SessionRecord {
  return {
    seq: 0,
    started,
    ended: started + 1,
    chapterId: "ch",
    flowHash: "f",
    events: [],
    prevHash: GENESIS,
    hash: "h",
    contentId,
  };
}
const ids = (rs: SessionRecord[]) => rs.map((r) => r.contentId);

describe("contentId is position-independent", () => {
  it("is the same for identical content at different chain positions", async () => {
    const content = {
      started: 100,
      ended: 110,
      chapterId: "ch04",
      flowHash: "abc",
      events: [{ kind: "compile_ok" as const, t: 1 }],
    };
    const atStart: SessionRecord = { ...content, seq: 0, prevHash: GENESIS, hash: "x" };
    const later: SessionRecord = { ...content, seq: 7, prevHash: "different-prev", hash: "y" };
    expect(await contentIdOf(atStart)).toBe(await contentIdOf(later));
  });
});

describe("appendSession + forest storage", () => {
  it("stamps contentId + lineageId and stores under the local lineage", async () => {
    const r = await appendSession({ started: 1, ended: 2, chapterId: "ch", flowHash: "f", events: [] });
    expect(r.contentId).toBeTruthy();
    expect(r.lineageId).toBe(localLineageId());
    expect(readForest()[localLineageId()]).toHaveLength(1);
  });

  it("migrates a v1 flat chain in as this device's lineage, once", async () => {
    store.set(STORAGE_KEY, JSON.stringify([rec("old1"), rec("old2")]));
    const forest = readForest();
    expect(ids(forest[localLineageId()])).toEqual(["old1", "old2"]);
    expect(store.get(FOREST_KEY)).toBeTruthy(); // persisted, so it won't re-migrate
  });
});

describe("mergeForest", () => {
  it("unions disjoint device lineages", async () => {
    const a: Forest = { dev1: [rec("a1")] };
    const b: Forest = { dev2: [rec("b1")] };
    const m = await mergeForest(a, b);
    expect(Object.keys(m).sort()).toEqual(["dev1", "dev2"]);
  });

  it("keeps the longer chain when the shorter is its prefix", async () => {
    const short: Forest = { dev1: [rec("c1"), rec("c2")] };
    const long: Forest = { dev1: [rec("c1"), rec("c2"), rec("c3")] };
    expect(ids((await mergeForest(short, long)).dev1)).toEqual(["c1", "c2", "c3"]);
  });

  it("is idempotent and convergent (order-independent)", async () => {
    const a: Forest = { dev1: [rec("c1"), rec("c2")], dev2: [rec("d1")] };
    const b: Forest = { dev1: [rec("c1"), rec("c2"), rec("c3")] };
    const ab = await mergeForest(a, b);
    const ba = await mergeForest(b, a);
    expect(ab).toEqual(ba); // convergent
    expect(await mergeForest(ab, ab)).toEqual(ab); // idempotent
  });

  it("falls back to a deterministic deduped union on a fork (never loses a record)", async () => {
    const a: Forest = { dev1: [rec("c1", 1), rec("cX", 2)] };
    const b: Forest = { dev1: [rec("c1", 1), rec("cY", 3)] };
    const merged = ids((await mergeForest(a, b)).dev1);
    expect(merged).toEqual(["c1", "cX", "cY"]); // deduped, ordered by started
    expect(ids((await mergeForest(b, a)).dev1)).toEqual(merged); // same both ways
  });
});

describe("verifyForest + lineageRoot", () => {
  it("verifies every lineage's chain, and catches a tampered record", async () => {
    await appendSession({ started: 1, ended: 2, chapterId: "ch", flowHash: "f", events: [] });
    await appendSession({ started: 3, ended: 4, chapterId: "ch", flowHash: "f", events: [] });
    const forest = readForest();
    expect(Object.values(await verifyForest(forest)).every((v) => v.valid)).toBe(true);

    forest[localLineageId()][0].ended = 999; // tamper the content, not the hash
    expect(Object.values(await verifyForest(forest)).some((v) => !v.valid)).toBe(true);
  });

  it("lineageRoot is deterministic over the same sessions", async () => {
    const a = [rec("c1"), rec("c2"), rec("c3")];
    expect(await lineageRoot(a)).toBe(await lineageRoot([rec("c1"), rec("c2"), rec("c3")]));
  });
});
