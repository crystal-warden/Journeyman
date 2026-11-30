import { create } from "zustand";
import { pointAtTests, type CodeLine, type FailureSummary } from "../help/failure";

/** The last toolchain run the app observed, and whether it moved the lesson. The Now card reads it. */
export interface LastRun {
  /** Increases with every run, so a step can tell runs made on it from earlier ones. */
  seq: number;
  /** The page the run was made on: its failure belongs to that lesson, not the next one opened. */
  chapterId: string | null;
  /** The command as typed, e.g. `python -m unittest`. */
  command: string;
  success: boolean;
  /** The steps the run advanced the lesson to; empty when it did not count. */
  advanced: string[];
  /** What a failed run said, for the "Stuck?" panel; null when the run passed. */
  failure: FailureSummary | null;
  /** The line of the learner's own code the failure blames (failure.ts `blamedLine`), when it names one. */
  blame?: CodeLine | null;
  /** How many runs in a row, this one included, failed the same way on this page (`sameFailure`); 0 for a pass. */
  streak: number;
}

/**
 * What makes two failures the same: the same first failing test, or else the same error line at the same blamed line.
 * Null when there is nothing to compare by.
 */
export function sameFailure(failure: FailureSummary | null, blame: CodeLine | null | undefined): string | null {
  if (!failure) return null;
  if (failure.failedTests.length > 0) return `test:${failure.failedTests[0]}`;
  if (!failure.errorLine) return null;
  return `error:${failure.errorLine}@${blame ? `${blame.file}:${blame.line}` : ""}`;
}

type Recorded = Omit<LastRun, "seq" | "streak">;

export const useLastRun = create<{ last: LastRun | null; record: (run: Recorded) => void }>((set, get) => ({
  last: null,
  record: (run) => {
    const prev = get().last;
    const key = run.success ? null : sameFailure(run.failure, run.blame);
    const repeats =
      key !== null &&
      prev &&
      !prev.success &&
      prev.chapterId === run.chapterId &&
      sameFailure(prev.failure, prev.blame) === key;
    const streak = run.success ? 0 : repeats ? prev.streak + 1 : 1;
    set({ last: { ...run, seq: (prev?.seq ?? 0) + 1, streak } });
  },
}));

/**
 * What the failure rung shows for the last run: its failure when it was on this page, the line it blames, and whether
 * to suggest the debugger, which is the same failure three times in a row, a line to put a breakpoint on, and a
 * debugger this build can run.
 */
export function failureView(
  last: LastRun | null,
  currentChapterId: string | undefined,
  debuggerAvailable: boolean,
  /** The tests of the step the learner is on: their failure is shown before a later step's, whichever the run printed first. */
  stepTests: readonly string[] = [],
) {
  const seen = last && !last.success && last.chapterId === (currentChapterId ?? null) ? last.failure : null;
  const pointed = seen && stepTests.length > 0 ? pointAtTests(seen, last?.blame ?? null, stepTests) : null;
  const failure = pointed ? pointed.failure : seen;
  const blame = failure ? (pointed ? pointed.blame : (last?.blame ?? null)) : null;
  const nudge = !!failure && !!blame && debuggerAvailable && (last?.streak ?? 0) >= 3;
  return { failure, blame, nudge };
}

/**
 * Whether a test run is still being settled: from the moment it starts until its outcome has reached the lesson.
 * The lesson panel says so quietly (`CheckingNote`), so the wait between the last test passing and the step moving
 * reads as the app working. It is display only: nothing is emitted or recorded for it.
 */
export const useRunChecking = create<{
  /** The run's process is going. */
  running: boolean;
  /** The run has exited and its outcome is being delivered to the lesson. */
  delivering: boolean;
  start: () => void;
  exited: () => void;
  delivered: () => void;
  /** Nothing is running any more (stopped, or failed before an outcome): drop a `running` that no outcome will end. */
  idle: () => void;
}>((set) => ({
  running: false,
  delivering: false,
  start: () => set({ running: true }),
  exited: () => set({ running: false, delivering: true }),
  delivered: () => set({ delivering: false }),
  idle: () => set((s) => (s.running ? { running: false } : s)),
}));
