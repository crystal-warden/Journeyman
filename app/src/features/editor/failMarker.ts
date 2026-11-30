import { useEffect } from "react";
import { create } from "zustand";
import type { CodeLine } from "../help/failure";
import { failureView, type LastRun } from "../now/lastRun";

/**
 * The line a failed run blames in the learner's own file, marked in the editor's gutter (failure.ts `blamedLine`).
 * Set when a run fails, gone when the next run starts or the learner edits that file: a mark on a line that has since
 * changed would point at the wrong thing.
 */
export const useFailMarker = create<{
  marker: CodeLine | null;
  show: (marker: CodeLine | null) => void;
  clear: () => void;
  /** The learner typed in `file`: a mark there no longer holds. */
  edited: (file: string) => void;
}>((set, get) => ({
  marker: null,
  show: (marker) => set({ marker }),
  clear: () => set({ marker: null }),
  edited: (file) => {
    if (get().marker?.file === file) set({ marker: null });
  },
}));

/** The marker's words, for its tooltip and for a screen reader. */
export function failMarkerText(m: CodeLine): string {
  return `The last run failed here: line ${m.line} of ${m.file}`;
}

/**
 * Sets the gutter mark from the failure the "Stuck?" panel shows (`failureView`): the failing test of the step the
 * learner is on before a later step's, so the mark and the panel always name the same failure. It is set when a run
 * is recorded or the step moves, and a mark the learner has since cleared by editing stays cleared until then.
 */
export function useFailMarkerFollowsPanel(
  last: LastRun | null,
  chapterId: string | undefined,
  stepTests: readonly string[],
) {
  const key = stepTests.join("+");
  useEffect(() => {
    useFailMarker.getState().show(failureView(last, chapterId, false, stepTests).blame);
    // `stepTests` is read through `key`, so a new array with the same names does not set the mark again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [last, chapterId, key]);
}
