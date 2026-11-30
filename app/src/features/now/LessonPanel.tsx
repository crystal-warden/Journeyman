import React from "react";
import type { ToolchainManifest } from "../../flows/toolchain";
import type { FlowStep } from "../../flows/guidedFlow";
import { InlineMarkdown } from "../../flows/InlineMarkdown";
import { splitStory, useStoryMode } from "../lesson/storyMode";
import { describeAwaiting, stepCommands, stepInstruction } from "./awaitText";
import { useLastRun, useRunChecking } from "./lastRun";
import { extractEarlierWork, extractGoals, extractHints } from "../help/hints";
import { lessonPosition } from "./lessonPosition";

interface LessonPanelProps {
  /** The page's label and title, e.g. "3.12 unittest: Unit testing framework". */
  lessonTitle: string;
  /** Every step of the lesson, in display order. */
  steps: readonly FlowStep[];
  /** What the current step waits for. */
  awaiting: readonly string[];
  complete: boolean;
  toolchain: ToolchainManifest | null | undefined;
  /** Whether a program is running in the terminal now (a Run chip would be typed into it as input). */
  programRunning: boolean;
  onRun: (command: string) => void;
  onShowQuestions: () => void;
  onRestart: () => void;
  /** The next lesson, once this one is complete, when there is one and it is open. */
  next: { label: string; go: () => void } | null;
  /** When the page on screen is not this lesson's: what to say, and the way back to the lesson's page. */
  away?: { text: string; action: string; go: () => void } | null;
}

const PSEUDO = /```pseudo\n([\s\S]*?)```/;
const OPEN_KEY = "journeyman.lessonPanel.open";

function readOpen(): boolean {
  try {
    return window.localStorage.getItem(OPEN_KEY) !== "0";
  } catch {
    return true;
  }
}

/**
 * The lesson, above the learner's work. A lesson reads as a story line, the pseudo-code of what to build, and a
 * checklist of one-line requirements; the current requirement opens with its commands, what it waits for, and the
 * last run the app saw when that run did not count. The reading has the left column to itself, because reading
 * and the task took turns in one panel.
 *
 * Folded, the panel is the current requirement alone, so a small window keeps its editor.
 */
export function LessonPanel(props: LessonPanelProps) {
  const {
    lessonTitle,
    steps,
    awaiting,
    complete,
    toolchain,
    programRunning,
    onRun,
    onShowQuestions,
    onRestart,
    next,
    away,
  } = props;
  const [open, setOpen] = React.useState(readOpen);
  // The step whose whole text is showing: a new step opens folded again.
  const [fullFor, setFullFor] = React.useState<string | null>(null);
  // The View menu's story setting: "Brief" leaves the story line out, for a learner who wants the task alone.
  const [storyMode] = useStoryMode();
  const last = useLastRun((s) => s.last);
  const checking = useRunChecking((s) => s.running || s.delivering);
  const current = steps.find((s) => s.current && s.awaiting.length > 0) ?? null;
  const currentId = current?.id ?? null;
  const fullText = fullFor !== null && fullFor === currentId;
  const setFullText = (v: boolean) => setFullFor(v ? currentId : null);
  // "Seen" is about runs made on this step: remember the last run's number when the step began.
  const [since, setSince] = React.useState<{ id: string | null; seq: number }>({ id: currentId, seq: last?.seq ?? 0 });
  if (since.id !== currentId) setSince({ id: currentId, seq: last?.seq ?? 0 });
  const seenRun = last && last.seq > since.seq && last.advanced.length === 0 ? last : null;
  // The story and the plan open by default on the first step, where the learner meets them; later they fold to
  // give the editor its room, and open again on request.
  const onFirst = current !== null && current.id === steps[0]?.id;
  const [planFor, setPlanFor] = React.useState<{ id: string | null; open: boolean } | null>(null);
  const planOpen = planFor && planFor.id === currentId ? planFor.open : onFirst;

  const toggle = () => {
    setOpen((o) => {
      try {
        window.localStorage.setItem(OPEN_KEY, o ? "0" : "1");
      } catch {
        /* a convenience only */
      }
      return !o;
    });
  };

  // The lesson's goals, when the pack states them in its brief: shown on the first step and, ticked, at the end.
  const { text: brief, goals } = extractGoals(steps[0]?.body ?? "");
  const story = firstParagraph(splitStory(brief).story);
  const pseudo = brief.match(PSEUDO)?.[1]?.trimEnd() ?? null;
  // The checklist and the count, as the breadcrumb counts them too (lessonPosition.ts).
  const { listed, workingOn, at } = lessonPosition(steps, complete);
  // The step a finished lesson rests on carries its closing: what was built, and often a "Try it" the learner should
  // do before moving on, with commands to run. It used to be hidden behind "Lesson complete." (every Try it and every closing
  // paragraph was invisible).
  const resting = complete ? (steps.find((s) => s.current) ?? steps[steps.length - 1]) : undefined;
  const closing = resting ? resting.body.replace(/^->.*$/gm, "").trim() : "";
  const closingCommands = closing ? stepCommands(closing, toolchain) : [];

  return (
    <section
      className={`lesson-panel${complete ? " lesson-panel-done" : ""}`}
      aria-label="Lesson"
      data-qa="lesson-panel"
    >
      <header className="lesson-panel-head">
        {/* The lesson title is a heading that holds the toggle (the disclosure pattern), never a heading inside a button. */}
        <h2 className="lesson-panel-heading">
          <button
            type="button"
            className="lesson-panel-toggle"
            onClick={toggle}
            aria-expanded={open}
            data-qa="lesson-toggle"
          >
            <span aria-hidden="true">{open ? "▾" : "▸"}</span> <strong>{lessonTitle}</strong>
          </button>
        </h2>
        <span className="lesson-panel-progress">
          {complete ? "✓ Complete" : listed.length > 0 ? `Step ${Math.max(at, 1)} of ${listed.length}` : ""}
        </span>
        <button type="button" className="lesson-panel-link" onClick={onRestart} data-qa="lesson-restart">
          Start over
        </button>
      </header>

      {/* The lesson stays where the learner's gates put it while the reader goes anywhere, so a learner reading another
          page is told which lesson this is and given the way back to its page. */}
      {away && (
        <p className="lesson-panel-away" data-qa="lesson-away">
          {away.text}{" "}
          <button type="button" className="lesson-panel-link" onClick={away.go} data-qa="lesson-away-go">
            {away.action}
          </button>
        </p>
      )}

      {/* Announced, so a screen-reader user hears where the lesson moved to, not only that it moved. Loading the
          lesson and a lesson without steps read differently. */}
      <div className="sr-only" role="status" aria-live="polite">
        {steps.length === 0
          ? "Loading the lesson…"
          : complete
            ? "Lesson complete"
            : current
              ? `Step ${Math.max(at, 1)} of ${listed.length}: ${current.title}`
              : ""}
      </div>

      {open && (story || pseudo) && !complete && (
        <button
          type="button"
          className="lesson-panel-link lesson-plan-toggle"
          onClick={() => setPlanFor({ id: currentId, open: !planOpen })}
          aria-expanded={planOpen}
        >
          {planOpen ? "Hide the story and the plan" : "Show the story and the plan"}
        </button>
      )}
      {open && planOpen && story && storyMode === "full" && (
        <p className="lesson-panel-story">
          <InlineMarkdown text={story} />
        </p>
      )}
      {open && planOpen && pseudo && (
        <pre className="lesson-panel-pseudo" aria-label="What to build, in pseudo-code">
          {pseudo}
        </pre>
      )}
      {open && onFirst && !complete && goals.length > 0 && <LessonGoals goals={goals} />}

      {complete ? (
        <div className="lesson-panel-complete" data-qa="now-card">
          {closing && (
            <div className="lesson-step-detail" data-qa="now-closing">
              {resting?.title && <strong className="lesson-step-title">{resting.title}</strong>}
              {closing.split(/\n\s*\n/).map((para, i) => (
                <div className="lesson-step-text" key={i}>
                  <InlineMarkdown text={para} />
                </div>
              ))}
              {closingCommands.length > 0 && (
                <div className="lesson-step-actions">
                  {closingCommands.map((cmd) => (
                    <button
                      key={cmd}
                      type="button"
                      className="now-card-chip"
                      data-qa="now-run"
                      disabled={programRunning}
                      title={
                        programRunning
                          ? "A program is running in the terminal; stop it first (Ctrl+C)"
                          : `Type ${cmd} in the terminal and run it`
                      }
                      onClick={() => onRun(cmd)}
                    >
                      <span aria-hidden="true">▶ </span>
                      <code>{cmd}</code>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {goals.length > 0 && <LessonGoals goals={goals} done />}
          <span>Lesson complete.</span>
          {next ? (
            <button type="button" className="btn btn-primary" data-qa="now-next" onClick={next.go}>
              Next: {next.label} →
            </button>
          ) : (
            <span className="lesson-panel-muted">That was the last lesson.</span>
          )}
        </div>
      ) : (
        <ol className="lesson-panel-steps">
          {listed.map((step) => {
            const isCurrent = step === current;
            const isWorking = step.id === workingOn;
            if (!open && !isCurrent) return null;
            const done = step.visited && !step.current && !isWorking;
            return (
              <li
                key={step.id}
                className={`lesson-step${isCurrent || isWorking ? " lesson-step-current" : ""}${done ? " lesson-step-done" : ""}`}
                data-qa={`lesson-step-${step.id}`}
              >
                <span className="lesson-step-mark" aria-hidden="true">
                  {done ? "✓" : isCurrent || isWorking ? "→" : "○"}
                </span>
                <div className="lesson-step-body">
                  <span className="lesson-step-title">
                    {!step.main && <span className="lesson-step-detour">Detour: </span>}
                    {step.title}
                    {done && <span className="sr-only"> (done)</span>}
                    {isCurrent && <span className="sr-only"> (current step)</span>}
                    {isWorking && <span className="sr-only"> (current requirement, its test failed)</span>}
                  </span>
                  {isCurrent && (
                    <CurrentStep
                      step={step}
                      awaiting={awaiting}
                      toolchain={toolchain}
                      programRunning={programRunning}
                      onRun={onRun}
                      onShowQuestions={onShowQuestions}
                      fullText={fullText}
                      setFullText={setFullText}
                      seen={seenRun}
                      checking={checking}
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

function CurrentStep(props: {
  step: FlowStep;
  awaiting: readonly string[];
  toolchain: ToolchainManifest | null | undefined;
  programRunning: boolean;
  onRun: (command: string) => void;
  onShowQuestions: () => void;
  fullText: boolean;
  setFullText: (v: boolean) => void;
  seen: { command: string; success: boolean } | null;
  /** A test run is finishing: its outcome has not reached the lesson yet. */
  checking: boolean;
}) {
  const { step, awaiting, toolchain, programRunning, onRun, onShowQuestions, fullText, setFullText, seen, checking } =
    props;
  // The pseudo-code shows above the checklist and the hints in the "Stuck?" panel, so neither repeats here.
  // The brief's story shows above the checklist ("Show the story and the plan"), so its step text starts at the task:
  // the whole brief, story and all, filled the 1.1 card.
  const own = splitStory(extractGoals(step.body.replace(PSEUDO, "")).text).task;
  const text = extractHints(extractEarlierWork(own).text).text.trim();
  const commands = stepCommands(text, toolchain);
  const instruction = stepInstruction(text, toolchain);
  // Only the expected move: listing every route that also advances ("you open triage.py, or python triage.py runs
  // without an error, or … or …", five of them on 1.1) buried the one the step asks for.
  const waits = describeAwaiting(step.expected ? [step.expected] : awaiting, toolchain, commands);
  const asksForQuestions = awaiting.includes("quiz_set_complete") || awaiting.includes("quiz_graded");
  // A step that gives code or a table gives data the learner needs, which the one-paragraph view would drop: it
  // always shows whole (twelve findings of 1.6 were once missed behind "Show the whole step").
  // A fence that only shows the command to type (```bash) is not data: the command is a run button already.
  const carriesData = /```|^\s*\|.*\|\s*$/m.test(text.replace(COMMAND_FENCE, ""));
  const more = !carriesData && text.length > instruction.length + 20;
  return (
    <div className="lesson-step-detail" data-qa="now-card">
      {fullText || carriesData ? (
        <div className="lesson-step-text">
          <InlineMarkdown text={text} />
        </div>
      ) : (
        instruction && (
          <div className="lesson-step-text">
            <InlineMarkdown text={instruction} />
          </div>
        )
      )}
      {more && (
        <button
          type="button"
          className="lesson-panel-link"
          onClick={() => setFullText(!fullText)}
          data-qa="now-show-step"
        >
          {fullText ? "Show less" : "Show the whole step"}
        </button>
      )}
      {(commands.length > 0 || asksForQuestions) && (
        <div className="lesson-step-actions">
          {commands.map((cmd) => (
            <button
              key={cmd}
              type="button"
              className="now-card-chip"
              data-qa="now-run"
              disabled={programRunning}
              title={
                programRunning
                  ? "A program is running in the terminal; stop it first (Ctrl+C)"
                  : `Type ${cmd} in the terminal and run it`
              }
              onClick={() => onRun(cmd)}
            >
              <span aria-hidden="true">▶ </span>
              <code>{cmd}</code>
            </button>
          ))}
          {asksForQuestions && (
            <button type="button" className="now-card-chip" data-qa="now-questions" onClick={onShowQuestions}>
              Go to the questions
            </button>
          )}
        </div>
      )}
      {waits && (
        <div className="lesson-step-waits">
          <span className="now-card-label">Moves on when</span> <InlineMarkdown text={waits} />
        </div>
      )}
      {checking && (
        <div className="lesson-step-waits" role="status" data-qa="now-checking">
          Checking the run…
        </div>
      )}
      {seen && (
        <div className="lesson-step-seen" role="status" data-qa="now-seen">
          <span className="now-card-label">Seen</span>{" "}
          <InlineMarkdown
            text={`\`${seen.command}\` ${seen.success ? "finished without an error" : "failed"}; this step is still waiting.`}
          />
        </div>
      )}
    </div>
  );
}

/** The lesson's goals: what the learner can do by its end, ticked once it is complete. */
export function LessonGoals({ goals, done = false }: { goals: readonly string[]; done?: boolean }) {
  return (
    <div className="lesson-goals" data-qa={done ? "lesson-goals-done" : "lesson-goals"}>
      <span className="now-card-label">{done ? "You can now" : "By the end"}</span>
      <ul className="lesson-goals-list">
        {goals.map((g, i) => (
          <li key={i} className={done ? "lesson-goal-done" : undefined}>
            <span className="lesson-goal-mark" aria-hidden="true">
              {done ? "✓" : "○"}
            </span>{" "}
            <InlineMarkdown text={g} />
            {done && <span className="sr-only"> (done)</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

const COMMAND_FENCE = /```(?:bash|sh|shell|console)\n[\s\S]*?```/g;

function firstParagraph(text: string): string {
  return (text.split(/\n\s*\n/)[0] ?? "").trim().replace(/\s*\n\s*/g, " ");
}
