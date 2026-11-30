import { describe, it, expect, beforeEach } from "vitest";
import { SessionAccumulator } from "./sessionAccumulator";
import { readLedger, verifyChain } from "./chain";
import useStudySessionSrc from "./useStudySession.ts?raw";

/**
 * The session flush semantics — previously locked inside `useStudySession`'s refs and only
 * inspectable, now proven: the dep-change flush (learner switches chapter/flow mid-session)
 * stamps pending events with the OLD identity, an empty session never writes, and a drained
 * accumulator cannot double-write.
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

describe("SessionAccumulator", () => {
  it("flushes pending work under the identity handed at flush time", async () => {
    const acc = new SessionAccumulator();
    acc.record({ kind: "compile_ok", t: 1000 });
    acc.record({ kind: "flow_step", t: 2000, detail: "check" });
    // The dep-change scenario: the hook's cleanup flushes with the OLD chapter/flow closure.
    const record = await acc.flush("ch03-01", "f".repeat(64));
    expect(record?.chapterId).toBe("ch03-01");
    expect(record?.flowHash).toBe("f".repeat(64));
    expect(record?.events).toHaveLength(2);
    expect(record?.started).toBe(1000);
    expect(record?.ended).toBe(2000);
    expect((await verifyChain()).valid).toBe(true);
  });

  it("an empty session never writes", async () => {
    const acc = new SessionAccumulator();
    expect(await acc.flush("ch01", "x".repeat(64))).toBeNull();
    expect(readLedger()).toHaveLength(0);
  });

  it("a flush drains: the same events cannot write twice", async () => {
    const acc = new SessionAccumulator();
    acc.record({ kind: "quiz_graded", t: 5000, detail: "good" });
    await acc.flush("ch02", "a".repeat(64));
    expect(await acc.flush("ch02", "a".repeat(64))).toBeNull();
    expect(readLedger()).toHaveLength(1);
  });

  it("work after a flush starts a NEW session, chained to the previous", async () => {
    const acc = new SessionAccumulator();
    acc.record({ kind: "compile_ok", t: 1000 });
    const first = await acc.flush("ch01", "a".repeat(64));
    acc.record({ kind: "compile_failed", t: 9000 });
    const second = await acc.flush("ch02", "b".repeat(64));
    expect(second?.prevHash).toBe(first?.hash);
    expect(second?.started).toBe(9000);
    expect((await verifyChain()).valid).toBe(true);
  });

  it("the hook's effect cleanup flushes via commit (source pin)", () => {
    // The React half cannot be rendered here (no jsdom, deliberately) — pin the seam instead:
    // the cleanup must call commit, and commit must depend on chapterId/flowHash so a context
    // change recreates it and triggers the cleanup flush.
    expect(useStudySessionSrc).toContain("void commit();");
    expect(useStudySessionSrc).toContain("[chapterId, flowHash]");
  });
});
