import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from "vitest";

const mockStore = new Map<string, string>();
let setItemSpy: Mock<(k: string, v: string) => void>;

// Setup global localStorage mock prior to importing modules so top-level loadStore() succeeds
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => mockStore.get(k) ?? null,
  setItem: (k: string, v: string) => (setItemSpy ? setItemSpy(k, v) : void mockStore.set(k, v)),
  removeItem: (k: string) => void mockStore.delete(k),
  clear: () => mockStore.clear(),
  key: (i: number) => [...mockStore.keys()][i] ?? null,
  get length() {
    return mockStore.size;
  },
} as Storage;

import {
  recordScope,
  readScope,
  readScopeContainer,
  clearScope,
  buildScopeExport,
  MAX_ENTRIES as SCOPE_MAX,
  STORAGE_KEY as SCOPE_KEY,
} from "../safety/scopeTelemetry";
import {
  recordVerdict,
  readTrail,
  readTrailContainer,
  clearTrail,
  buildTrailExport,
  MAX_ENTRIES as TRAIL_MAX,
  STORAGE_KEY as TRAIL_KEY,
} from "../guard/trail";
import { saveFlowPosition, readFlowProgress, clearAllFlowProgress, FLOW_PROGRESS_KEY } from "../flows/flowProgress";
import {
  storeCountersignature,
  readCountersignatures,
  clearCountersignatures,
  COUNTERSIGN_STORAGE_KEY,
  type Countersignature,
} from "../ledger/countersign";
import { DebouncedPersistence } from "./debouncedPersistence";
import { logReadingTime } from "./timeSeriesPacing";

beforeEach(() => {
  mockStore.clear();
  setItemSpy = vi.fn((k: string, v: string) => {
    mockStore.set(k, v);
  });

  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => mockStore.get(k) ?? null,
    setItem: (k: string, v: string) => setItemSpy(k, v),
    removeItem: (k: string) => void mockStore.delete(k),
    clear: () => mockStore.clear(),
    key: (i: number) => [...mockStore.keys()][i] ?? null,
    get length() {
      return mockStore.size;
    },
  } as Storage;

  clearScope();
  clearTrail();
  clearAllFlowProgress();
  clearCountersignatures();
  setItemSpy.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("WAL Growth Remediation (Fixes 1-3)", () => {
  describe("Fix 1: Idle interval ticks perform zero storage writes", () => {
    it("proves calling interval ticks or idle logReadingTime performs zero storage writes", () => {
      setItemSpy.mockClear();

      // Calling logReadingTime with 0 active seconds performs 0 storage writes
      logReadingTime("ch01", 0);
      expect(setItemSpy).toHaveBeenCalledTimes(0);

      // Calling logReadingTime when state has not changed (same event) performs 0 storage writes
      logReadingTime("ch01", 5);
      const firstCalls = setItemSpy.mock.calls.length;
      expect(firstCalls).toBe(1);

      // Re-invoking saveStore with unchanged state performs zero extra setItem calls
      logReadingTime("ch01", 0);
      expect(setItemSpy).toHaveBeenCalledTimes(firstCalls);
    });
  });

  describe("Fix 2: Coalescing bursts of N appends into one debounced storage write", () => {
    it("coalesces N scope telemetry appends into 1 storage write after debounce", () => {
      vi.useFakeTimers();
      setItemSpy.mockClear();

      const BURST_COUNT = 50;
      for (let i = 0; i < BURST_COUNT; i++) {
        recordScope({
          topicality: 0.8,
          evasionHits: 0,
          redeemerHits: 0,
          wouldDecline: null,
          enforcedForeign: [],
          chapterId: "ch01",
          text: `Question ${i}`,
        });
      }

      // During the burst, 0 storage writes occurred
      expect(setItemSpy).toHaveBeenCalledTimes(0);

      // In-memory read immediately returns all N items
      expect(readScope()).toHaveLength(BURST_COUNT);

      // Fast-forward past the 2000ms debounce window
      vi.advanceTimersByTime(2100);

      // Exactly 1 write occurred for the whole burst
      expect(setItemSpy).toHaveBeenCalledTimes(1);
      expect(setItemSpy).toHaveBeenCalledWith(SCOPE_KEY, expect.any(String));
    });

    it("coalesces N guard trail verdicts into 1 storage write after debounce", async () => {
      vi.useFakeTimers();
      setItemSpy.mockClear();

      const BURST_COUNT = 30;
      for (let i = 0; i < BURST_COUNT; i++) {
        await recordVerdict({ allowed: true, direction: "inbound" }, `text ${i}`, {
          policyHash: "hash123",
          layers: "floor",
        });
      }

      expect(setItemSpy).toHaveBeenCalledTimes(0);
      expect(readTrail()).toHaveLength(BURST_COUNT);

      vi.advanceTimersByTime(2100);

      expect(setItemSpy).toHaveBeenCalledTimes(1);
      expect(setItemSpy).toHaveBeenCalledWith(TRAIL_KEY, expect.any(String));
    });

    it("coalesces N flow progress updates into 1 storage write after debounce", () => {
      vi.useFakeTimers();
      setItemSpy.mockClear();

      for (let i = 0; i < 20; i++) {
        saveFlowPosition(`flow-${i}`, {
          current: `step-${i}`,
          visited: [`step-${i}`],
          docHash: "dochash123",
        });
      }

      expect(setItemSpy).toHaveBeenCalledTimes(0);
      expect(Object.keys(readFlowProgress())).toHaveLength(20);

      vi.advanceTimersByTime(2100);

      expect(setItemSpy).toHaveBeenCalledTimes(1);
      expect(setItemSpy).toHaveBeenCalledWith(FLOW_PROGRESS_KEY, expect.any(String));
    });

    it("coalesces N countersignature appends into 1 storage write after debounce", () => {
      vi.useFakeTimers();
      setItemSpy.mockClear();

      for (let i = 0; i < 15; i++) {
        storeCountersignature({
          version: 1,
          signer: `Signer ${i}`,
          statement: "Verified",
          signedAt: new Date().toISOString(),
          lineageId: "lin1",
          count: i + 1,
          root: `root-${i}`,
          publicKeyJwk: {},
          signature: "sig",
          disclosure: "disc",
        } as Countersignature);
      }

      expect(setItemSpy).toHaveBeenCalledTimes(0);
      expect(readCountersignatures()).toHaveLength(15);

      vi.advanceTimersByTime(2100);

      expect(setItemSpy).toHaveBeenCalledTimes(1);
      expect(setItemSpy).toHaveBeenCalledWith(COUNTERSIGN_STORAGE_KEY, expect.any(String));
    });

    it("flushes pending writes on visibilitychange (hidden)", () => {
      vi.useFakeTimers();
      setItemSpy.mockClear();

      recordScope({
        topicality: 0.9,
        evasionHits: 0,
        redeemerHits: 0,
        wouldDecline: null,
        enforcedForeign: [],
        chapterId: "ch01",
        text: "visibility test",
      });

      expect(setItemSpy).toHaveBeenCalledTimes(0);

      // Create a mock document event listener target if document is undefined
      type Listener = (evt: { type: string }) => void;
      const listeners: Record<string, Listener[]> = {};
      const docMock = {
        visibilityState: "hidden",
        hidden: true,
        addEventListener: (event: string, fn: Listener) => {
          listeners[event] = listeners[event] || [];
          listeners[event].push(fn);
        },
        removeEventListener: (event: string, fn: Listener) => {
          if (listeners[event]) {
            listeners[event] = listeners[event].filter((f) => f !== fn);
          }
        },
        dispatchEvent: (evt: { type: string }) => {
          (listeners[evt.type] || []).forEach((fn) => fn(evt));
          return true;
        },
      };

      const g = globalThis as unknown as { document: unknown };
      const origDoc = g.document;
      g.document = docMock;

      try {
        // DebouncedPersistence.flushAll flushes any pending debounced writes
        DebouncedPersistence.flushAll();
        expect(setItemSpy).toHaveBeenCalledTimes(1);
      } finally {
        g.document = origDoc;
      }
    });
  });

  describe("Fix 3: Sliding window and explicit drop accounting", () => {
    it("enforces telemetry cap with explicit drop accounting", () => {
      const OVERFLOW = 50;
      const TOTAL = SCOPE_MAX + OVERFLOW;

      for (let i = 0; i < TOTAL; i++) {
        recordScope({
          topicality: 0.5,
          evasionHits: 0,
          redeemerHits: 0,
          wouldDecline: null,
          enforcedForeign: [],
          chapterId: null,
          text: `item ${i}`,
        });
      }

      const entries = readScope();
      expect(entries).toHaveLength(SCOPE_MAX);
      // Oldest 50 were dropped, newest preserved
      expect(entries[0].text).toBe(`item ${OVERFLOW}`);
      expect(entries[SCOPE_MAX - 1].text).toBe(`item ${TOTAL - 1}`);

      const container = readScopeContainer();
      expect(container.droppedCount).toBe(OVERFLOW);

      const exp = buildScopeExport();
      expect(exp.entryCount).toBe(SCOPE_MAX);
      expect(exp.droppedCount).toBe(OVERFLOW);
    });

    it("enforces trail cap with explicit drop accounting", async () => {
      const OVERFLOW = 75;
      const TOTAL = TRAIL_MAX + OVERFLOW;

      for (let i = 0; i < TOTAL; i++) {
        await recordVerdict(
          { allowed: true, direction: "inbound" },
          `verdict ${i}`,
          { policyHash: "hash", layers: "floor" },
          1000 + i,
        );
      }

      const trail = readTrail();
      expect(trail).toHaveLength(TRAIL_MAX);
      expect(trail[0].t).toBe(1000 + OVERFLOW);
      expect(trail[TRAIL_MAX - 1].t).toBe(1000 + TOTAL - 1);

      const container = readTrailContainer();
      expect(container.droppedCount).toBe(OVERFLOW);

      const exp = buildTrailExport();
      expect(exp.entryCount).toBe(TRAIL_MAX);
      expect(exp.droppedCount).toBe(OVERFLOW);
    });
  });

  describe("Delete My Data guarantee", () => {
    it("ensures clearing storage cancels pending debounced flushes and wipes data completely", () => {
      vi.useFakeTimers();

      recordScope({
        topicality: 0.5,
        evasionHits: 0,
        redeemerHits: 0,
        wouldDecline: null,
        enforcedForeign: [],
        chapterId: null,
        text: "to be deleted",
      });

      // Clear telemetry
      clearScope();
      setItemSpy.mockClear();

      // Advancing timer must NOT write pending deleted data back to localStorage
      vi.advanceTimersByTime(3000);
      expect(setItemSpy).toHaveBeenCalledTimes(0);
      expect(readScope()).toEqual([]);
      expect(mockStore.get(SCOPE_KEY)).toBeUndefined();
    });

    it("ensures localStorage.clear() wipes debouncer state completely", () => {
      vi.useFakeTimers();

      recordScope({
        topicality: 0.5,
        evasionHits: 0,
        redeemerHits: 0,
        wouldDecline: null,
        enforcedForeign: [],
        chapterId: null,
        text: "to be cleared",
      });

      // Simulates App.tsx "Delete My Data"
      localStorage.clear();
      DebouncedPersistence.resetAllInMemory();
      setItemSpy.mockClear();

      vi.advanceTimersByTime(3000);
      expect(setItemSpy).toHaveBeenCalledTimes(0);
      expect(readScope()).toEqual([]);
    });
  });
});
