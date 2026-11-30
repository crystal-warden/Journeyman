import { useState } from "react";
import type { ChapterPacingMetrics } from "../../utils/timeSeriesPacing";

/**
 * A review reminder, in plain words, shown only when one is due: the chapter's questions have been answered before
 * and the spaced-review schedule says it is time to answer them again. It used to show on every page, a new
 * learner's first included, as "Time-Series Adaptive Pacing" with a mastery percentage, a "cycle horizon" and a
 * "re-review cycle" date. Nothing is shown otherwise.
 */
export function ChapterPacingCard({
  pacing,
  now,
}: {
  pacing: ChapterPacingMetrics;
  availableQuizCount?: number;
  now?: number;
}) {
  // The clock is read once, when the card first shows, not on every render (react-hooks/purity).
  const [shownAt] = useState(() => Date.now());
  const answeredBefore = pacing.masteryScore > 0;
  if (!answeredBefore || pacing.nextReviewDueAt > (now ?? shownAt)) return null;
  return (
    <div
      role="note"
      data-qa="review-due"
      style={{
        padding: "8px 12px",
        borderRadius: "6px",
        border: "1px solid var(--border-color)",
        marginBottom: "14px",
        fontSize: "0.85rem",
      }}
    >
      Time to review: answer this chapter's questions again, so what you learned here stays fresh.
    </div>
  );
}
