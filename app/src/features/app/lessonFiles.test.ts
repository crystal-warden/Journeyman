import { describe, expect, it } from "vitest";
import src from "./useAppTerminal.ts?raw";

// A lesson's starter files (receive/src/lib.rs, a review exercise) arrive only when the lesson opens; the
// pre-run delivery brings gate files alone. The frontend refactor once dropped the lesson-open delivery and
// every Act I lesson from ch01-03 on failed with "cannot find crate `receive`". This pins it in place.
describe("lesson-open file delivery", () => {
  it("delivers gate AND starter files when a lesson opens", () => {
    expect(src).toMatch(/lessonEntries\(portfolio, lessonId, \["gate", "starter"\]\)/);
    expect(src).toMatch(/workspaceReadyFor !== packId/);
  });
});
