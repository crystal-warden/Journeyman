import { describe, it, expect, beforeEach } from "vitest";
import { QUIZ_SET_COMPLETE_KEY, isQuizSetComplete, markQuizSetComplete } from "./quizSetState";
import appFileSrc from "../App.tsx?raw";
import useAppGuidedFlowSrc from "../features/app/useAppGuidedFlow.ts?raw";
const appSrc = appFileSrc + "\n" + useAppGuidedFlowSrc;
import guidedPathSrc from "../features/lesson/ChapterPracticeBank.tsx?raw";
import bundleSrc from "../ledger/bundle.ts?raw";

/**
 * Quiz-set completion is persisted STATE. A learner can finish the always-visible quiz before reaching
 * the step that waits on it; the gate must still open, including on a model-less device.
 */
describe("quiz-set completion state", () => {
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

  it("records completion per chapter and is idempotent", () => {
    const ch = "rust-book@1.0.0:ch04-02-references-and-borrowing";
    expect(isQuizSetComplete(ch)).toBe(false);
    markQuizSetComplete(ch);
    markQuizSetComplete(ch);
    expect(isQuizSetComplete(ch)).toBe(true);
    expect(JSON.parse(store.get(QUIZ_SET_COMPLETE_KEY)!)).toEqual([ch]);
  });

  it("is pack-qualified: one pack's completion never opens another pack's gate", () => {
    markQuizSetComplete("prismpath@2.0.0:ch01-the-shared-model");
    expect(isQuizSetComplete("rust-book@1.0.0:ch01-the-shared-model")).toBe(false);
  });

  it("fails to floor on corrupt storage", () => {
    store.set(QUIZ_SET_COMPLETE_KEY, "{not json");
    expect(isQuizSetComplete("x@1:y")).toBe(false);
    markQuizSetComplete("x@1:y");
    expect(isQuizSetComplete("x@1:y")).toBe(true);
  });

  it("the app re-delivers quiz_set_complete when a step awaiting it becomes current", () => {
    expect(appSrc).toContain('guidedFlow.awaiting.includes("quiz_set_complete")');
    // The lesson waits on its own page's set, wherever the reader is (the displayed lesson follows gates, 2026-10-30).
    expect(appSrc).toContain("isQuizSetComplete(lessonQuizSetKey)");
    expect(appSrc).toContain("markQuizSetComplete(quizSetChapterKey)");
  });

  it("the quiz and flashcard components remount per chapter (no carried-over set flag)", () => {
    const quiz = guidedPathSrc.slice(guidedPathSrc.indexOf("<QuizComponent"));
    expect(quiz.slice(0, 600)).toMatch(/key=\{currentChapter\?\.id/);
    const cards = guidedPathSrc.slice(guidedPathSrc.indexOf("<FlashcardsComponent"));
    expect(cards.slice(0, 200)).toMatch(/key=\{currentChapter\?\.id/);
  });

  it("completed sets travel with the progress bundle", () => {
    expect(bundleSrc).toContain(QUIZ_SET_COMPLETE_KEY);
  });
});
