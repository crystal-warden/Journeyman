import React from "react";
import type { Chapter } from "../../types";
import type { ErrorTranslation } from "../../content/errorTranslation";
import { InlineMarkdown } from "../../flows/InlineMarkdown";
import { retrieveRanked } from "../../utils/rag";
import { failureView, useLastRun } from "../now/lastRun";
import type { CodeLine } from "./failure";

interface StuckPanelProps {
  /** The step the learner is on: its title and text steer "Read this", its hints fill the ladder. */
  step: { id: string; title: string; text: string; hints: string[] } | null;
  chapters: Chapter[];
  currentChapterId?: string;
  /** "3.12 unittest: …" for a chapter id. */
  labelFor: (chapter: Chapter) => string;
  /** The pack's explanations of the last failure (the error map's matches). */
  explanations: ErrorTranslation[];
  onReadChapter: (id: string) => void;
  /** Files the step builds on (a drill's module), with the lesson that checked each and whether it is done. */
  earlier: { path: string; label: string; done: boolean; chapterId: string }[];
  onOpenFile: (path: string) => void;
  /**
   * The learner's own last working version (src/portfolio/rollback.ts), when a full test run has passed: the lesson
   * it was in and when, in words, and `start`, which rolls back and resolves with the archive folder the current
   * files went to (null when nothing needed changing), or throws.
   */
  rollback?: RollbackOffer | null;
  /** Open a file at a line: the line a failed run blames. */
  onOpenLine?: (file: string, line: number) => void;
  /** The tests the step's own move waits on, so a failed run shows this step's failure before a later step's. */
  stepTests?: readonly string[];
  /** The pack's toolchain has a debugger this build can run, so a breakpoint and Debug can be suggested. */
  debuggerAvailable?: boolean;
  /** True when a local model is serving, so the mentor can answer. */
  mentorReady: boolean;
  onAskMentor: (question: string) => void;
}

/**
 * "Stuck?": help that works on every device, in the order a learner needs it. The failure the app saw, explained
 * from the pack's own error map; book sections that match the step and the error, found by keyword search over
 * the reading; the step's hints, one at a time; the learner's earlier work; their own last working version, when they
 * have one; and last, the mentor, only when a local model is
 * installed. Nothing above the mentor depends on it.
 */
export function StuckPanel(props: StuckPanelProps) {
  const {
    step,
    chapters,
    currentChapterId,
    labelFor,
    explanations,
    onReadChapter,
    earlier,
    onOpenFile,
    rollback,
    onOpenLine,
    debuggerAvailable = false,
    stepTests,
    mentorReady,
    onAskMentor,
  } = props;
  const last = useLastRun((s) => s.last);
  const [open, setOpen] = React.useState(true);
  // The failure's block folds to its first and last lines, so the rest of the ladder stays in view.
  const [wholeBlock, setWholeBlock] = React.useState(false);
  // How many hints are showing, per step: a new step starts with none.
  const [shown, setShown] = React.useState<{ stepId: string | null; n: number }>({ stepId: null, n: 0 });
  const hintsShown = shown.stepId === (step?.id ?? null) ? shown.n : 0;
  // A failure belongs to the lesson it happened on; another lesson's would only mislead.
  const { failure, blame, nudge } = failureView(last, currentChapterId, debuggerAvailable, stepTests);

  // What the step and the failure are about, without the commands every step mentions (`python -m unittest`) or
  // the gates' long names, which matched whichever page happened to discuss unittest.
  const prose = (text?: string) => (text ?? "").replace(/`[^`]*`/g, " ");
  const query = [prose(step?.title), prose(step?.text), failure?.errorLine].filter(Boolean).join(" ");
  const reading = React.useMemo(
    () => (query ? retrieveRanked(query, chapters, 3).filter((r) => r.chapter.id !== currentChapterId) : []),
    [query, chapters, currentChapterId],
  );

  const openHint = () => {
    if (!step || hintsShown >= step.hints.length) return;
    const n = hintsShown + 1;
    setShown({ stepId: step.id, n });
  };

  return (
    <section className="stuck-panel" aria-label="Help when you are stuck" data-qa="stuck-panel">
      <button type="button" className="stuck-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span> <strong>Stuck?</strong>
      </button>
      {open && (
        <div className="stuck-body">
          {failure && (
            <div className="stuck-rung stuck-failure" data-qa="stuck-failure">
              <div className="stuck-label">Your last run</div>
              <div>
                <InlineMarkdown
                  text={
                    failure.failedTests.length
                      ? `\`${last!.command}\` failed: ${failure.failedTests.map((t) => `\`${t}\``).join(", ")}.`
                      : `\`${last!.command}\` failed.`
                  }
                />
              </div>
              {failure.excerpt.length > 0 && (
                <>
                  <pre className="stuck-excerpt">
                    {(wholeBlock || failure.excerpt.length <= 5
                      ? failure.excerpt
                      : [
                          ...failure.excerpt.slice(0, 2),
                          "…",
                          failure.errorLine ?? failure.excerpt[failure.excerpt.length - 1],
                        ]
                    ).join("\n")}
                  </pre>
                  {failure.excerpt.length > 5 && (
                    <button type="button" className="lesson-panel-link" onClick={() => setWholeBlock(!wholeBlock)}>
                      {wholeBlock ? "Show less" : "Show the whole block"}
                    </button>
                  )}
                </>
              )}
              {blame && <BlamedLine blame={blame} onOpenLine={onOpenLine} />}
              {nudge && blame && <DebugNudge blame={blame} />}
              {explanations.map((e) => (
                <div key={e.code} className="stuck-explain">
                  <strong>{e.title}.</strong> {e.plain} <em>{e.fix}</em>
                  {e.chapterId && (
                    <>
                      {" "}
                      <button type="button" className="lesson-panel-link" onClick={() => onReadChapter(e.chapterId!)}>
                        Read about it
                      </button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}

          {reading.length > 0 && (
            <div className="stuck-rung" data-qa="stuck-reading">
              <div className="stuck-label">Read this</div>
              <ul className="stuck-list">
                {reading.map((r) => (
                  <li key={r.chapter.id}>
                    <button
                      type="button"
                      className="lesson-panel-link"
                      data-qa={`stuck-read-${r.chapter.id}`}
                      onClick={() => onReadChapter(r.chapter.id)}
                    >
                      {labelFor(r.chapter)}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {step && step.hints.length > 0 && (
            <div className="stuck-rung" data-qa="stuck-hints">
              <div className="stuck-label">Hints</div>
              <ol className="stuck-list">
                {step.hints.slice(0, hintsShown).map((h, i) => (
                  <li key={i}>
                    <InlineMarkdown text={h} />
                  </li>
                ))}
              </ol>
              {hintsShown < step.hints.length && (
                <button type="button" className="now-card-chip" onClick={openHint} data-qa="stuck-hint">
                  Show hint {hintsShown + 1} of {step.hints.length}
                </button>
              )}
            </div>
          )}

          {earlier.length > 0 && (
            <div className="stuck-rung" data-qa="stuck-earlier">
              <div className="stuck-label">Your earlier work</div>
              <ul className="stuck-list">
                {earlier.map((w) => (
                  <li key={w.path}>
                    {w.done ? (
                      <>
                        <button type="button" className="lesson-panel-link" onClick={() => onOpenFile(w.path)}>
                          {w.path}
                        </button>{" "}
                        <span className="stuck-note">passed in {w.label}</span>
                      </>
                    ) : (
                      <>
                        <code>{w.path}</code> <span className="stuck-note">comes from {w.label}, not done yet:</span>{" "}
                        <button type="button" className="lesson-panel-link" onClick={() => onReadChapter(w.chapterId)}>
                          go there
                        </button>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {rollback && <RollbackRung key={rollback.when} {...rollback} />}

          <div className="stuck-rung stuck-mentor">
            {mentorReady ? (
              <button
                type="button"
                className="lesson-panel-link"
                onClick={() =>
                  onAskMentor(
                    failure?.errorLine
                      ? `I'm on "${step?.title ?? "this step"}" and got: ${failure.errorLine}. What should I look at?`
                      : `I'm on "${step?.title ?? "this step"}". What should I look at first?`,
                  )
                }
              >
                Ask the mentor
              </button>
            ) : (
              <span className="stuck-note">
                The mentor answers when the local model is installed; everything above works without it.
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export interface RollbackOffer {
  /** When the passing run was, as the learner reads it ("25 Oct 2026, 10:15"). */
  when: string;
  /** The lesson it was in ("3.4 Totals"). */
  lesson: string;
  /** How many of the learner's files it holds. */
  files: number;
  start: () => Promise<{ archive: string | null }>;
}

export type RollbackPhase = "offer" | "confirm" | "working" | { archive: string | null } | "failed";

/**
 * "Roll back to your last working version": the learner's own files as they were when their tests last all passed,
 * never the pack's. Their current files go to the archive first. Confirmed here in the panel,
 * never by a browser dialog. Keyed by the version, so a newer one starts at the offer again.
 */
export function RollbackRung({
  when,
  lesson,
  files,
  start,
  initial = "offer",
}: RollbackOffer & { initial?: RollbackPhase }) {
  const [phase, setPhase] = React.useState<RollbackPhase>(initial);
  const go = async () => {
    setPhase("working");
    try {
      setPhase(await start());
    } catch (err) {
      console.warn("[rollback]", err);
      setPhase("failed");
    }
  };
  return (
    <div className="stuck-rung" data-qa="stuck-rollback">
      <div className="stuck-label">Your last working version</div>
      {phase === "offer" && (
        <>
          <p className="stuck-note">
            Your tests last all passed on {when}, in {lesson}. You can put the {files === 1 ? "file" : `${files} files`}{" "}
            you wrote back the way you had {files === 1 ? "it" : "them"} then. Your current files are copied into the{" "}
            <code>archive</code> folder in your workspace first, so nothing is lost.
          </p>
          <button
            type="button"
            className="now-card-chip"
            onClick={() => setPhase("confirm")}
            data-qa="stuck-rollback-offer"
          >
            Roll back to your last working version
          </button>
        </>
      )}
      {(phase === "confirm" || phase === "working") && (
        <div role="group" aria-label="Confirm the rollback">
          <p>
            The files you wrote go back to how they were on {when}, and files you added since then move to the archive
            with your current versions. The pack&apos;s tests stay as they are.
          </p>
          <button
            type="button"
            className="now-card-chip"
            onClick={() => void go()}
            disabled={phase === "working"}
            data-qa="stuck-rollback-confirm"
          >
            {phase === "working" ? "Rolling back…" : "Yes, roll back"}
          </button>{" "}
          <button
            type="button"
            className="lesson-panel-link"
            onClick={() => setPhase("offer")}
            disabled={phase === "working"}
          >
            Keep my files
          </button>
        </div>
      )}
      {phase === "failed" && (
        <p role="status" className="stuck-note">
          The rollback did not finish. Any file it had already replaced is in the <code>archive</code> folder.
        </p>
      )}
      {typeof phase === "object" && (
        <p role="status" className="stuck-note" data-qa="stuck-rollback-done">
          {phase.archive ? (
            <>
              Your files are back to how they were on {when}. The versions you had a moment ago are in{" "}
              <code>{phase.archive}</code>.
            </>
          ) : (
            <>Your files already matched your last working version, so nothing changed.</>
          )}
        </p>
      )}
    </div>
  );
}

/** The line the failure blames, marked in the editor, with a way to go there. */
export function BlamedLine({
  blame,
  onOpenLine,
}: {
  blame: CodeLine;
  onOpenLine?: (file: string, line: number) => void;
}) {
  return (
    <div className="stuck-blame" data-qa="stuck-blame">
      It points at line {blame.line} of <code>{blame.file}</code>, marked in the editor.{" "}
      {onOpenLine && (
        <button type="button" className="lesson-panel-link" onClick={() => onOpenLine(blame.file, blame.line)}>
          Show the line
        </button>
      )}
    </div>
  );
}

/** One plain line toward the debugger: no alarm, and nothing that needs the mentor. */
export function DebugNudge({ blame }: { blame: CodeLine }) {
  return (
    <p className="stuck-note" data-qa="stuck-debug-nudge">
      This has failed the same way three times. A breakpoint on line {blame.line} of <code>{blame.file}</code>, then
      Debug and Step Over, lets you watch the values as that code runs.
    </p>
  );
}
