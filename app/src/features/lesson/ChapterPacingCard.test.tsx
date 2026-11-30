import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ChapterPacingCard } from "./ChapterPacingCard";
import type { ChapterPacingMetrics } from "../../utils/timeSeriesPacing";

const base: ChapterPacingMetrics = {
  chapterId: "python:tut-01",
  totalActiveSeconds: 300,
  sessionsCount: 1,
  lastConsumedAt: 0,
  unlockedBatches: 1,
  masteryScore: 0,
  cycleDiameterDays: 3,
  nextReviewDueAt: 10_000,
};

describe("ChapterPacingCard", () => {
  it("shows nothing to a learner who has not answered the chapter's questions", () => {
    expect(renderToStaticMarkup(<ChapterPacingCard pacing={base} now={20_000} />)).toBe("");
  });
  it("shows nothing before a review is due", () => {
    expect(renderToStaticMarkup(<ChapterPacingCard pacing={{ ...base, masteryScore: 60 }} now={5_000} />)).toBe("");
  });
  it("says plainly when a review is due, with no pacing jargon", () => {
    const html = renderToStaticMarkup(<ChapterPacingCard pacing={{ ...base, masteryScore: 60 }} now={20_000} />);
    expect(html).toContain("Time to review");
    expect(html).not.toMatch(/Mastery|Cycle|Batch|Time-Series/);
  });
});
