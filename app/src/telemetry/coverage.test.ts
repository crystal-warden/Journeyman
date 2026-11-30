import { describe, it, expect, beforeEach } from "vitest";
import { MAX_ENTRIES, STORAGE_KEY, buildExport, clearCoverage, readCoverage, recordCoverage } from "./coverage";
import { retrieveWithScore } from "../utils/rag";
import type { Chapter } from "../types";
// Read our own source as a string so the no-network assertion needs no Node builtins.
import coverageSource from "./coverage.ts?raw";

// jsdom is not configured for this project, so provide the minimum storage surface the module uses.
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

const entry = (over: Partial<Parameters<typeof recordCoverage>[0]> = {}) => ({
  perWord: 1,
  score: 4,
  words: 4,
  chapterId: "ch01",
  grounded: false,
  text: "how does ownership work",
  ...over,
});

describe("coverage telemetry", () => {
  it("records locally and reads back", () => {
    recordCoverage(entry());
    const log = readCoverage();
    expect(log).toHaveLength(1);
    expect(log[0].chapterId).toBe("ch01");
    expect(log[0].t).toBeGreaterThan(0);
  });

  it("keeps the log bounded — a tuning sample, not an archive", () => {
    for (let i = 0; i < MAX_ENTRIES + 25; i++) {
      recordCoverage(entry({ chapterId: `ch${i}` }));
    }
    const log = readCoverage();
    expect(log).toHaveLength(MAX_ENTRIES);
    // The most recent are kept.
    expect(log[log.length - 1].chapterId).toBe(`ch${MAX_ENTRIES + 24}`);
  });

  it("is cleared by removing its key — which Delete My Data already does", () => {
    recordCoverage(entry());
    clearCoverage();
    expect(readCoverage()).toEqual([]);
    // App.tsx calls localStorage.clear(); prove our key is the only thing we own.
    recordCoverage(entry());
    localStorage.clear();
    expect(readCoverage()).toEqual([]);
    expect(STORAGE_KEY.startsWith("journeyman.")).toBe(true);
  });

  it("survives a corrupt log without throwing", () => {
    localStorage.setItem(STORAGE_KEY, "{not json");
    expect(readCoverage()).toEqual([]);
    expect(() => recordCoverage(entry())).not.toThrow();
  });

  describe("export", () => {
    it("EXCLUDES question text by default", () => {
      recordCoverage(entry({ text: "something personal" }));
      const out = buildExport();
      expect(out.includesQuestionText).toBe(false);
      expect(JSON.stringify(out)).not.toContain("something personal");
      // ...while still carrying what makes a threshold choosable.
      expect(out.entries[0]).toHaveProperty("perWord");
      expect(out.entries[0]).toHaveProperty("chapterId");
    });

    it("includes question text only when explicitly requested", () => {
      recordCoverage(entry({ text: "something personal" }));
      const out = buildExport(true);
      expect(out.includesQuestionText).toBe(true);
      expect(JSON.stringify(out)).toContain("something personal");
    });

    it("summarises the distribution, which is the point of collecting it", () => {
      recordCoverage(entry({ perWord: 0, score: 0 }));
      recordCoverage(entry({ perWord: 2, score: 8 }));
      recordCoverage(entry({ perWord: 4, score: 16 }));
      const { summary, entryCount } = buildExport();
      expect(entryCount).toBe(3);
      expect(summary.zeroMatchRate).toBeCloseTo(1 / 3);
      expect(summary.perWord.min).toBe(0);
      expect(summary.perWord.max).toBe(4);
    });

    it("returns the export rather than sending it", () => {
      // The function's contract is to hand back an object for review. Submission is a separate,
      // deliberate act by the learner — there is no code path here that transmits anything.
      const out = buildExport();
      expect(out).toBeTypeOf("object");
      expect(out.version).toBe(1);
    });
  });

  it("contains no network code at all — enforced, not merely disabled", () => {
    // The strongest form of "this never phones home" is that there is nothing here to enable. If
    // someone later adds a fetch to this module, this fails and the privacy claim gets re-reviewed.
    const code = coverageSource.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const forbidden of ["fetch(", "XMLHttpRequest", "WebSocket", "navigator.sendBeacon", "axios"]) {
      expect(code, `coverage.ts must not contain ${forbidden}`).not.toContain(forbidden);
    }
  });
});

describe("retrieval score (the topicality signal)", () => {
  const chapters: Chapter[] = [
    {
      id: "ch04",
      title: "Understanding Ownership",
      content: "<p>Ownership is Rust's most unique feature; borrowing and references.</p>",
    },
    {
      id: "ch01",
      title: "Getting Started",
      content: "<p>Install rustc and cargo.</p>",
    },
  ];

  it("scores an on-topic question above an off-topic one", () => {
    const onTopic = retrieveWithScore("how does ownership and borrowing work", chapters);
    const offTopic = retrieveWithScore("what is the capital of France", chapters);
    expect(onTopic.perWord).toBeGreaterThan(offTopic.perWord);
    expect(offTopic.score).toBe(0);
  });

  it("normalises by query length so scores are comparable", () => {
    const short = retrieveWithScore("ownership", chapters);
    const padded = retrieveWithScore("ownership please explain thoroughly with plenty of extra filler words", chapters);
    // Raw score barely moves, but per-word drops — which is why the threshold uses per-word.
    expect(padded.perWord).toBeLessThan(short.perWord);
  });

  it("still returns a chapter for an unmatched question (redirect, never refuse)", () => {
    const r = retrieveWithScore("what is the capital of France", chapters);
    expect(r.chapter).toBeDefined();
    expect(r.score).toBe(0);
  });

  it("handles an empty corpus and an empty query", () => {
    expect(retrieveWithScore("anything", []).score).toBe(0);
    expect(retrieveWithScore("", chapters).queryWords).toBe(0);
    expect(retrieveWithScore("", chapters).perWord).toBe(0);
  });
});

describe("the semantic signal is summarized separately from the lexical one", () => {
  it("summarizes only the questions where the semantic tier ran", () => {
    localStorage.clear();
    // Three questions on a device WITH the embedder, two on a device without.
    recordCoverage({
      perWord: 1,
      score: 3,
      words: 3,
      chapterId: "a",
      grounded: true,
      semanticScore: 0.8,
      semanticStatus: "active",
      text: "q1",
    });
    recordCoverage({
      perWord: 0.5,
      score: 1,
      words: 2,
      chapterId: "b",
      grounded: true,
      semanticScore: 0.6,
      semanticStatus: "active",
      text: "q2",
    });
    recordCoverage({
      perWord: 0,
      score: 0,
      words: 2,
      chapterId: "c",
      grounded: true,
      semanticScore: 0.4,
      semanticStatus: "active",
      text: "q3",
    });
    recordCoverage({
      perWord: 1,
      score: 2,
      words: 2,
      chapterId: "d",
      grounded: false,
      semanticScore: null,
      semanticStatus: "unavailable: no embedder on this device",
      text: "q4",
    });
    recordCoverage({
      perWord: 1,
      score: 2,
      words: 2,
      chapterId: "e",
      grounded: false,
      semanticScore: null,
      semanticStatus: "unavailable: no embedder on this device",
      text: "q5",
    });

    const out = buildExport();

    // The lexical figure covers everything — it is the one every device produces.
    expect(out.entryCount).toBe(5);
    // The semantic one covers only three, and says so. An absent score must NOT be folded in as a
    // zero: "the book covers none of this" and "this device has no embedder" are different facts,
    // and averaging the second into the distribution would fit a threshold to nothing.
    expect(out.summary.semantic).not.toBeNull();
    expect(out.summary.semantic!.n).toBe(3);
    expect(out.summary.semantic!.min).toBeCloseTo(0.4, 5);
    expect(out.summary.semantic!.max).toBeCloseTo(0.8, 5);
  });

  it("reports no semantic summary at all on a device that never ran it", () => {
    localStorage.clear();
    recordCoverage({
      perWord: 1,
      score: 2,
      words: 2,
      chapterId: "a",
      grounded: false,
      semanticScore: null,
      semanticStatus: "unavailable: no embedder on this device",
      text: "q",
    });
    const out = buildExport();
    // Null rather than a zeroed object — an empty distribution is not a distribution of zeros.
    expect(out.summary.semantic).toBeNull();
    expect(out.summary.perWord.max).toBe(1);
  });

  it("carries both signals per entry, and still never the question text", () => {
    localStorage.clear();
    recordCoverage({
      perWord: 1,
      score: 2,
      words: 2,
      chapterId: "a",
      grounded: true,
      semanticScore: 0.7,
      semanticStatus: "active",
      text: "secret question",
    });
    const out = buildExport();
    const entry = out.entries[0] as Record<string, unknown>;
    expect(entry.semanticScore).toBeCloseTo(0.7, 5);
    expect(entry.semanticStatus).toBe("active");
    expect(entry.text).toBeUndefined();
    expect(JSON.stringify(out)).not.toContain("secret question");
  });
});
