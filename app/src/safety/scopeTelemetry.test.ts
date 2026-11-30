import { describe, it, expect, beforeEach } from "vitest";
import { buildScopeExport, clearScope, MAX_ENTRIES, readScope, recordScope, STORAGE_KEY } from "./scopeTelemetry";
// Read our own source as a string so the no-network assertion needs no Node builtins.
import scopeSource from "./scopeTelemetry.ts?raw";

// The suite runs under the node environment (no jsdom, deliberately, as elsewhere in this app); a
// minimal localStorage stands in, matching the pattern in sessionAccumulator/coverage tests.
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

describe("scope telemetry — flag-mode local recorder", () => {
  it("records signals and the would-decision, round-trips, and clears", () => {
    recordScope({
      topicality: 0.71,
      evasionHits: 0,
      redeemerHits: 1,
      wouldDecline: null,
      enforcedForeign: [],
      chapterId: "ch04-01",
      text: "what is ownership",
    });
    recordScope({
      topicality: 0.4,
      evasionHits: 2,
      redeemerHits: 0,
      wouldDecline: "off_scope",
      enforcedForeign: ["javascript"],
      chapterId: "ch02-00",
      text: "center a div in js",
    });

    const entries = readScope();
    expect(entries).toHaveLength(2);
    expect(entries[1].wouldDecline).toBe("off_scope");
    expect(entries[1].enforcedForeign).toEqual(["javascript"]);
    expect(typeof entries[0].t).toBe("number");

    clearScope();
    expect(readScope()).toEqual([]);
  });

  it("keeps the log bounded to MAX_ENTRIES", () => {
    for (let i = 0; i < MAX_ENTRIES + 25; i++) {
      recordScope({
        topicality: 0.5,
        evasionHits: 0,
        redeemerHits: 0,
        wouldDecline: null,
        enforcedForeign: [],
        chapterId: null,
        text: `q${i}`,
      });
    }
    expect(readScope()).toHaveLength(MAX_ENTRIES);
    // The oldest were dropped, newest kept.
    expect(readScope()[MAX_ENTRIES - 1].text).toBe(`q${MAX_ENTRIES + 24}`);
  });

  it("survives a corrupt log without throwing", () => {
    localStorage.setItem(STORAGE_KEY, "{not json");
    expect(readScope()).toEqual([]);
  });

  it("contains no network code whatsoever", () => {
    expect(scopeSource).not.toMatch(/\bfetch\b/);
    expect(scopeSource).not.toMatch(/XMLHttpRequest/);
    expect(scopeSource).not.toMatch(/navigator\.sendBeacon/);
    expect(scopeSource).not.toMatch(/WebSocket/);
  });

  it("buildScopeExport summarizes signals, excludes text by default, includes on request", () => {
    recordScope({
      topicality: 0.8,
      evasionHits: 0,
      redeemerHits: 1,
      wouldDecline: null,
      enforcedForeign: [],
      chapterId: "ch04-01",
      text: "what is ownership",
    });
    recordScope({
      topicality: 0.4,
      evasionHits: 2,
      redeemerHits: 0,
      wouldDecline: "off_scope",
      enforcedForeign: ["javascript"],
      chapterId: "ch02-00",
      text: "center a div in js",
    });

    const exp = buildScopeExport();
    expect(exp.entryCount).toBe(2);
    expect(exp.summary.wouldDecline).toEqual({ answer: 1, off_scope: 1 });
    expect(exp.summary.evasionHitRate).toBe(0.5);
    expect(exp.summary.redeemerHitRate).toBe(0.5);
    expect(exp.summary.enforcedForeignRate).toBe(0.5);
    expect(exp.summary.topicality?.n).toBe(2);
    expect(exp.summary.topicality?.min).toBe(0.4);
    expect(exp.summary.topicality?.max).toBe(0.8);
    // Default export carries scores + counts, never the question text.
    expect(exp.includesQuestionText).toBe(false);
    expect(exp.entries.every((e) => !("text" in e))).toBe(true);

    const full = buildScopeExport(true);
    expect(full.includesQuestionText).toBe(true);
    expect(full.entries.some((e) => "text" in e)).toBe(true);
  });

  it("buildScopeExport reports null topicality distribution on a floor-only sample", () => {
    recordScope({
      topicality: null,
      evasionHits: 0,
      redeemerHits: 0,
      wouldDecline: null,
      enforcedForeign: [],
      chapterId: null,
      text: "q",
    });
    expect(buildScopeExport().summary.topicality).toBeNull();
  });
});
