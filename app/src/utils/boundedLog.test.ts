import { beforeEach, describe, expect, it } from "vitest";
import { DebouncedPersistence, createBoundedLog } from "./debouncedPersistence";
import { quantile } from "./quantile";
import { RECORD_KEYS } from "../records/store";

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

const KEY = RECORD_KEYS.guard_trail;

describe("a bounded log", () => {
  it("keeps the newest entries and counts what it dropped", () => {
    const log = createBoundedLog<number>({ record: "guard_trail", maxEntries: 3 });
    for (let i = 1; i <= 5; i++) log.append(i);
    expect(log.entries()).toEqual([3, 4, 5]);
    expect(log.container()).toEqual({ version: 1, entries: [3, 4, 5], droppedCount: 2 });
    log.clear();
  });

  it("writes one record document when flushed and reads it back", () => {
    const log = createBoundedLog<string>({ record: "guard_trail", maxEntries: 10 });
    log.append("a");
    expect(store.has(KEY)).toBe(false);
    log.flush();
    expect(JSON.parse(store.get(KEY)!)).toEqual({ version: 1, entries: ["a"], droppedCount: 0 });
    log.clear();
    expect(store.has(KEY)).toBe(false);
  });

  it("reads a bare array from an older version, and a damaged record as empty", () => {
    const log = createBoundedLog<number>({ record: "guard_trail", maxEntries: 10 });
    store.set(KEY, JSON.stringify([1, 2]));
    expect(log.container()).toEqual({ version: 1, entries: [1, 2], droppedCount: 0 });
    store.set(KEY, "not json");
    expect(log.container()).toEqual({ version: 1, entries: [], droppedCount: 0 });
    store.set(KEY, JSON.stringify({ entries: [7], droppedCount: "many" }));
    expect(log.container()).toEqual({ version: 1, entries: [7], droppedCount: 0 });
    log.clear();
  });

  it("is cleared with every other persisted record, as Delete My Data clears them", () => {
    const log = createBoundedLog<number>({ record: "guard_trail", maxEntries: 10 });
    log.append(1);
    log.flush();
    DebouncedPersistence.clearAll();
    expect(store.has(KEY)).toBe(false);
    expect(log.entries()).toEqual([]);
  });
});

describe("the one quantile", () => {
  it("takes the lower neighbour of sorted numbers and is 0 for none", () => {
    expect(quantile([], 0.5)).toBe(0);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2);
    expect(quantile([1, 2, 3, 4], 0.9)).toBe(3);
    expect(quantile([5], 0.9)).toBe(5);
    expect(quantile([1, 2, 3, 4], 1)).toBe(4);
  });
});
