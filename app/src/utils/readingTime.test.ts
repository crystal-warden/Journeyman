import { describe, it, expect, beforeEach, vi } from "vitest";

const mockStore = new Map<string, string>();
const writes: string[] = [];
// A localStorage mock in place before the module loads (it reads the store at import).
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => mockStore.get(k) ?? null,
  setItem: (k: string, v: string) => {
    writes.push(k);
    mockStore.set(k, v);
  },
  removeItem: (k: string) => void mockStore.delete(k),
  clear: () => mockStore.clear(),
  key: (i: number) => [...mockStore.keys()][i] ?? null,
  get length() {
    return mockStore.size;
  },
} as Storage;

import { compactReadingEvents, logReadingTime, getChapterPacing, SESSION_GAP_MS } from "./timeSeriesPacing";

const STORAGE_KEY = "journeyman_time_series_v1";
const stored = () => JSON.parse(mockStore.get(STORAGE_KEY) ?? "{}").readingEvents ?? [];

describe("reading time stays bounded (the 2026-10-12 disk-fill fix)", () => {
  beforeEach(() => {
    writes.length = 0;
    vi.useRealTimers();
  });

  it("continued reading of one chapter extends its session instead of adding an event", () => {
    const before = stored().length;
    logReadingTime("rust-book:ch03-02", 60);
    logReadingTime("rust-book:ch03-02", 60);
    logReadingTime("rust-book:ch03-02", 60);
    const events = stored();
    expect(events.length).toBe(before + 1);
    expect(events[events.length - 1].activeSeconds).toBe(180);
    expect(getChapterPacing("rust-book:ch03-02").totalActiveSeconds).toBe(180);
  });

  it("another chapter, or a gap longer than a session, starts a new event", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-12T09:00:00Z"));
    logReadingTime("rust-book:ch04-01", 60);
    const n = stored().length;
    logReadingTime("rust-book:ch04-02", 60);
    expect(stored().length).toBe(n + 1);
    vi.setSystemTime(Date.now() + SESSION_GAP_MS + 1000);
    logReadingTime("rust-book:ch04-02", 60);
    expect(stored().length).toBe(n + 2);
  });

  it("an old store of 5-second events compacts to one event per session", () => {
    const t0 = Date.parse("2026-10-10T08:00:00Z");
    // A weekend of an open window: one 5-second event every 5 seconds for 10 hours on one chapter.
    const old = Array.from({ length: 7200 }, (_, i) => ({
      timestamp: t0 + i * 5000,
      chapterId: "rust-book:ch01-03",
      activeSeconds: 5,
    }));
    const compact = compactReadingEvents(old);
    expect(compact).toHaveLength(1);
    expect(compact[0].activeSeconds).toBe(36000);
    expect(compact[0].timestamp).toBe(old[old.length - 1].timestamp);
  });
});
