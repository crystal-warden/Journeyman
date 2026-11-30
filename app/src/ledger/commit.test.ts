import { describe, it, expect, beforeEach } from "vitest";
import { appendSession, clearLedger, readLedger, verifyChain } from "./chain";
import { SNAPSHOT_KEY, clearSnapshots, manifestHash, readSnapshot, storeSnapshot } from "./snapshot";

/**
 * "Commit to Record" — the constraint under test is the one review discovered: `canonicalize`
 * hashes a FIXED field set, so the commit had to fit inside the existing record shape
 * (`artifactHash` + `detail`) as a pure union extension. These tests prove the extension broke
 * nothing (old records still verify, mixed chains verify) and that the snapshot store honors the
 * ledger's privacy posture (whole-ledger deletion covers the code).
 */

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

const FLOW = "f".repeat(64);

describe("workspace_commit in the chain", () => {
  it("a chain mixing old kinds and commits verifies end to end", async () => {
    await appendSession({
      started: 1_000_000,
      ended: 1_500_000,
      chapterId: "ch01",
      flowHash: FLOW,
      events: [{ kind: "compile_ok", t: 1_000_100 }],
    });
    const hash = await manifestHash({ "src/main.rs": "fn main() {}" });
    await appendSession({
      started: 2_000_000,
      ended: 2_500_000,
      chapterId: "ch01",
      flowHash: FLOW,
      events: [
        {
          kind: "workspace_commit",
          t: 2_000_100,
          artifactHash: hash,
          detail: JSON.stringify({
            message: "first commit",
            files: ["src/main.rs"],
            compile: "ok",
          }),
        },
      ],
    });
    const result = await verifyChain();
    expect(result.valid).toBe(true);
    expect(result.length).toBe(2);
  });

  it("records hashed before the kind existed still verify (canonicalize untouched)", async () => {
    // A record with only pre-commit kinds is exactly what an existing learner's ledger holds.
    await appendSession({
      started: 1_000_000,
      ended: 1_500_000,
      chapterId: "ch02",
      flowHash: FLOW,
      events: [
        { kind: "quiz_graded", t: 1_000_100, detail: "good" },
        { kind: "flow_step", t: 1_000_200, detail: "compiler_check" },
      ],
    });
    expect((await verifyChain()).valid).toBe(true);
  });

  it("an unverified commit is visibly unverified inside the hashed entry", async () => {
    await appendSession({
      started: 1_000_000,
      ended: 1_000_001,
      chapterId: "ch03",
      flowHash: FLOW,
      events: [
        {
          kind: "workspace_commit",
          t: 1_000_000,
          artifactHash: "a".repeat(64),
          detail: JSON.stringify({
            message: "browser commit",
            files: ["src/main.rs"],
            compile: "unverified",
          }),
        },
      ],
    });
    const [record] = readLedger();
    const detail = JSON.parse(record.events[0].detail!);
    expect(detail.compile).toBe("unverified");
    // ...and it is part of what the hash covers: tampering it to "ok" breaks verification.
    record.events[0].detail = JSON.stringify({ ...detail, compile: "ok" });
    expect((await verifyChain([record])).valid).toBe(false);
  });
});

describe("the snapshot store", () => {
  it("manifest hash is path-order independent and content-sensitive", async () => {
    const a = await manifestHash({ "a.rs": "one", "b.rs": "two" });
    const b = await manifestHash({ "b.rs": "two", "a.rs": "one" });
    const c = await manifestHash({ "a.rs": "one", "b.rs": "CHANGED" });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  it("round-trips content by hash, idempotently", async () => {
    const files = { "src/main.rs": 'fn main() { println!("hi"); }' };
    const hash = await storeSnapshot(files);
    expect(await storeSnapshot(files)).toBe(hash);
    expect((await readSnapshot(hash))?.files).toEqual(files);
    expect(await readSnapshot("0".repeat(64))).toBeNull();
  });

  it("clearLedger removes the snapshots with the chain", async () => {
    await storeSnapshot({ "src/main.rs": "fn main() {}" });
    expect(store.has(SNAPSHOT_KEY)).toBe(true);
    await clearLedger();
    expect(store.has(SNAPSHOT_KEY)).toBe(false);
  });

  it("corrupt snapshot storage reads as empty rather than crashing", async () => {
    store.set(SNAPSHOT_KEY, "{not json");
    expect(await readSnapshot("a".repeat(64))).toBeNull();
    await clearSnapshots();
    expect(store.has(SNAPSHOT_KEY)).toBe(false);
  });
});
