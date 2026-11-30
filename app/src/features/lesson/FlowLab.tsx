import { useState } from "react";
import { analyzeFlow, type FlowAnalysis } from "../../flows/flowRunner";
import {
  translateErrors,
  type ErrorMap,
  type ErrorTranslation as ErrorTranslationT,
} from "../../content/errorTranslation";
import { ErrorTranslation } from "../../components/ErrorTranslation";

/**
 * The Flow Lab — the PrismPath capstone surface.
 *
 * The learner writes a flow and the shell RUNS it on its own vendored kernel: parse, check
 * portability, and trace the path it takes. Immediate "you built a working flow" feedback — the
 * reward a compile pass can't give, because you watch your own flow's path light up. Fires
 * `flow_authored` / `flow_validated` / `flow_ran` so a lesson can gate on real, observed authoring.
 */
const STARTER = `---
name: my_first_flow
start: greet
---

## greet
Say hello and ask what the user needs.
-> triage: on event mentor_replied

## triage
Decide where this goes.
-> done: on event quiz_graded

## done
Wrap up.
`;

export interface FlowLabProps {
  /** Deliver an observed authoring event to the lesson flow (flow_authored/validated/ran). */
  onEvent?: (event: string) => void;
  /** The active pack's error map — a failed flow's error is translated against it (validation-error
   *  translator). Absent ⇒ the raw `✗` message only. */
  errorMap?: ErrorMap;
  resolveChapterTitle?: (chapterId: string) => string | undefined;
  onReadChapter?: (chapterId: string) => void;
  onAskMentor?: (t: ErrorTranslationT) => void;
}

function FlowLabResultOk({ result }: { result: FlowAnalysis }) {
  return (
    <div className="flow-lab-result ok">
      <p>
        <span aria-hidden="true">✓ </span>Valid — {result.nodeCount} steps
        {result.portable
          ? ", runs on the floor tier (no model needed)"
          : " — note: a semantic edge needs a model to route"}
        .
      </p>
      <p className="flow-lab-path">
        {result.path!.map((n: string, i: number) => (
          <span key={`${n}-${i}`}>
            {i > 0 && <span className="flow-lab-arrow"> → </span>}
            <span className="flow-lab-node">{n}</span>
          </span>
        ))}
      </p>
    </div>
  );
}

export function FlowLab({ onEvent, errorMap, resolveChapterTitle, onReadChapter, onAskMentor }: FlowLabProps) {
  const [text, setText] = useState(STARTER);
  const [result, setResult] = useState<FlowAnalysis | null>(null);
  const [authored, setAuthored] = useState(false);
  const [noKernel, setNoKernel] = useState(false);
  const [helpDismissed, setHelpDismissed] = useState(false);

  const edit = (v: string) => {
    setText(v);
    if (!authored) {
      setAuthored(true);
      onEvent?.("flow_authored");
    }
  };

  const run = async () => {
    const a = await analyzeFlow(text);
    if (a === null) {
      setNoKernel(true);
      return;
    }
    setResult(a);
    setHelpDismissed(false);
    onEvent?.("flow_ran");
    if (a.valid) onEvent?.("flow_validated");
  };

  // The validation-error translator: the failed flow's message, matched against the pack's error map.
  const translations: ErrorTranslationT[] =
    result && !result.valid && result.error && errorMap ? translateErrors(result.error, errorMap, 1) : [];

  return (
    <section className="flow-lab" aria-label="Flow Lab">
      <h4>Flow Lab — write a flow, run it</h4>
      <p className="flow-lab-hint">
        Edit the flow, then run it. The shell parses it with its own PrismPath kernel and traces the path it takes.
      </p>
      <textarea
        className="flow-lab-editor"
        spellCheck={false}
        value={text}
        onChange={(e) => edit(e.target.value)}
        aria-label="Your flow"
      />
      <button type="button" className="btn flow-lab-run" onClick={() => void run()}>
        <span aria-hidden="true">▶ </span>Run flow
      </button>
      {/* The run's verdict is announced: it appears below the button, where a screen reader would not go looking. */}
      <div role="status" data-qa="flow-lab-status">
        {noKernel && (
          <p className="flow-lab-result error">
            No routing kernel is installed in this build, so a flow can't be run here.
          </p>
        )}
        {result && !result.valid && (
          <p className="flow-lab-result error">
            <span aria-hidden="true">✗ </span>Not valid: {result.error}
          </p>
        )}
        {result && result.valid && <FlowLabResultOk result={result} />}
      </div>
      {translations.length > 0 && !helpDismissed && (
        <ErrorTranslation
          translations={translations}
          resolveChapterTitle={resolveChapterTitle ?? (() => undefined)}
          onReadChapter={onReadChapter ?? (() => {})}
          onAskMentor={onAskMentor ?? (() => {})}
          onDismiss={() => setHelpDismissed(true)}
        />
      )}
    </section>
  );
}
