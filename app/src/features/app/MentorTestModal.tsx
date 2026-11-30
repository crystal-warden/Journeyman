import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useDialogFocus } from "./useDialogFocus";
import { MENTOR_MODELS } from "../mentor/modelInfo";
import { aiAttributes, copyMarked, unsignedProvenance, type AiProvenance } from "../mentor/aiMarking";
import {
  NOT_RECOMMENDED_WARNING,
  deviceSentence,
  firstChoice,
  gigabytes,
  msText,
  outcomeText,
  phaseText,
  progressText,
  tierMeaning,
  tierName,
  type MentorOverride,
  type Outcome,
  type Phase,
  type RunState,
  type TestEstimate,
} from "./mentorTest";

/**
 * Options > Test This Computer for the Mentor. The device estimate is conservative and never runs
 * a model; this dialog runs one, once, when the person asks: it shows what the estimate found and means, lets them pick
 * a model from the catalogue (a larger one too, with a plain warning when the estimate does not recommend it), runs a
 * short bounded test they can cancel at any moment, and shows how the model answered and how fast. A model that proved
 * at least usable can be chosen as the mentor, and only by that click (mentor/user_override.rs).
 */

const nameOf = (file: string) => MENTOR_MODELS.find((m) => m.file === file)?.name ?? file.replace(/\.gguf$/i, "");
const licenseOf = (file: string) => MENTOR_MODELS.find((m) => m.file === file)?.license ?? "license not stated";
/** The model as a mentor answer's record names it (`serving_model`, the file's stem). */
const stemOf = (file: string) => file.replace(/\.gguf$/i, "");
const sizeOf = (file: string, bytes: number) => MENTOR_MODELS.find((m) => m.file === file)?.size ?? gigabytes(bytes);

export interface MentorTestViewProps {
  estimate: TestEstimate | null;
  selected: string | null;
  onSelect: (file: string) => void;
  run: RunState;
  /** The model the person chose as the mentor in this dialog, once the click went through. */
  chosen: string | null;
  error: string | null;
  onStart: () => void;
  onCancel: () => void;
  onDownload: (file: string) => void;
  onUse: (file: string) => void;
  onClose: () => void;
}

/** The dialog's markup, with every state passed in, so its tests need no app behind it. */
export function MentorTestView(p: MentorTestViewProps) {
  const running = p.run.status === "running" || p.run.status === "starting";
  // Escape closes the dialog; a test in progress is cancelled with it, so nothing runs unseen.
  const ref = useDialogFocus(() => {
    if (running) p.onCancel();
    p.onClose();
  });
  const est = p.estimate;
  const model = est?.models.find((m) => m.file === p.selected) ?? null;
  const notRecommended = model !== null && !model.recommended;
  const done = p.run.status === "done" ? p.run : null;
  const finished =
    done && done.outcome.kind === "finished" ? (done.outcome as Extract<Outcome, { kind: "finished" }>) : null;
  // The answer is marked as a mentor answer is (C5, aiMarking.ts): signed, or flagged unsigned, never unmarked.
  const marking = finished && done ? (done.provenance ?? unsignedProvenance(stemOf(done.modelFile), "")) : undefined;
  const canChoose =
    finished !== null &&
    done !== null &&
    finished.verdict !== "too_slow" &&
    done.modelFile === p.selected &&
    est?.mentor_model !== done.modelFile &&
    p.chosen !== done.modelFile;
  const status = p.chosen
    ? `${nameOf(p.chosen)} is your mentor now. Settings shows your choice and can undo it.`
    : running
      ? phaseText(p.run)
      : done && est
        ? outcomeText(done.outcome, est.thresholds, est.limits.seconds) +
          (done.mentorResumed ? " The mentor has started again." : "")
        : "";

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mentor-test-title"
      aria-describedby="mentor-test-intro"
    >
      <div className="modal-content settings-content" ref={ref}>
        <div className="modal-header">
          <h2 id="mentor-test-title" className="settings-title">
            Test This Computer for the Mentor
          </h2>
          <button
            type="button"
            className="btn btn-icon-only"
            aria-label="Close Test This Computer for the Mentor"
            onClick={() => {
              if (running) p.onCancel();
              p.onClose();
            }}
          >
            ✕
          </button>
        </div>
        <div className="modal-body settings-body">
          <p id="mentor-test-intro">
            Journeyman decides what this computer runs from a careful estimate, and never runs a model to find out. Here
            you can run one yourself, once, and see how it answers and how fast.
          </p>

          {!est ? (
            p.error ? null : (
              <p>Reading this computer…</p>
            )
          ) : (
            <>
              <section className="settings-section" aria-labelledby="mentor-test-estimate-heading">
                <h3 id="mentor-test-estimate-heading">What Journeyman estimated</h3>
                <p>{deviceSentence(est.device)}</p>
                <p>
                  The estimate for this computer is {tierName(est.estimated_tier)}. {tierMeaning(est.estimated_tier)}
                </p>
                {est.override && <OverrideNote o={est.override} />}
              </section>

              <fieldset className="settings-section" disabled={running}>
                <legend>Model to test</legend>
                {est.models.map((m) => {
                  const id = `mentor-test-model-${m.file.replace(/[^A-Za-z0-9]/g, "-")}`;
                  const facts = [
                    `${sizeOf(m.file, m.approx_bytes)} download`,
                    licenseOf(m.file),
                    m.downloaded ? "downloaded" : "not downloaded",
                    m.fits_in_memory
                      ? m.recommended
                        ? "recommended here"
                        : "not recommended here"
                      : "too large for this computer's memory, so it cannot be tested",
                  ];
                  return (
                    <div key={m.file} className="settings-option">
                      <input
                        type="radio"
                        name="mentor-test-model"
                        id={id}
                        checked={p.selected === m.file}
                        disabled={!m.fits_in_memory}
                        onChange={() => p.onSelect(m.file)}
                        aria-describedby={`${id}-facts`}
                      />
                      <label htmlFor={id}>{nameOf(m.file)}</label>
                      <span id={`${id}-facts`} className="settings-hint">
                        {" "}
                        {facts.join(" · ")}
                      </span>
                    </div>
                  );
                })}
              </fieldset>

              {/* Mounted always, so a screen reader hears the warning when a choice brings it. */}
              <div role="status" aria-live="polite" className="mentor-test-warning">
                {notRecommended && (
                  <p>
                    <strong>{NOT_RECOMMENDED_WARNING}</strong>
                  </p>
                )}
              </div>

              <p className="settings-hint">
                The test starts the model on its own, asks it one short question, and stops it after{" "}
                {est.limits.max_tokens} tokens of answer or {est.limits.seconds} seconds, whichever comes first. It uses{" "}
                {est.limits.threads} of this computer's cores at a low priority. If the mentor is running, it pauses for
                the test and starts again afterwards, so the two models never share the memory. Cancel stops the model
                at once and frees its memory.
              </p>
            </>
          )}

          {/* The phase is announced; the running count beside it is read on demand, not every quarter second. */}
          <div role="status" aria-live="polite" className="mentor-test-status">
            {status && <p>{status}</p>}
          </div>
          {running && <p className="mentor-test-progress">{progressText(p.run)}</p>}
          <div role="alert">{p.error && <p className="dl-error-message">{p.error}</p>}</div>

          {finished && done && (
            <section className="settings-section" aria-labelledby="mentor-test-result-heading">
              <h3 id="mentor-test-result-heading">How {nameOf(done.modelFile)} did</h3>
              <dl className="mentor-test-result">
                <dt>Loading the model</dt>
                <dd>{msText(finished.load_ms)}</dd>
                <dt>Until the first word of the answer</dt>
                <dd>{msText(finished.first_token_ms)}</dd>
                <dt>Writing speed</dt>
                <dd>
                  {finished.tokens_per_second} tokens a second ({finished.tokens} tokens
                  {finished.capped ? ", cut at the limit" : ""})
                </dd>
              </dl>
              {est && <p className="settings-hint">The question: {est.prompt}</p>}
              <div
                className="mentor-test-answer-message"
                {...aiAttributes(marking)}
                onCopy={(e) => copyMarked(e, marking, finished.answer)}
              >
                <div className="chat-message-header">
                  <span>The model's answer</span>
                  <span className="badge badge-ai" style={{ fontSize: "0.62rem", padding: "1px 5px" }}>
                    AI-generated
                  </span>
                </div>
                <blockquote className="mentor-test-answer">{finished.answer}</blockquote>
              </div>
            </section>
          )}

          <div className="dl-actions">
            {running ? (
              <button type="button" className="btn btn-primary" onClick={p.onCancel}>
                Cancel the test
              </button>
            ) : (
              <>
                <button type="button" className="btn" onClick={p.onClose}>
                  Close
                </button>
                {canChoose && done && (
                  <button type="button" className="btn" onClick={() => p.onUse(done.modelFile)}>
                    Use this model as my mentor
                  </button>
                )}
                {model && !model.downloaded && model.fits_in_memory && (
                  <button type="button" className="btn btn-primary" onClick={() => p.onDownload(model.file)}>
                    Download {nameOf(model.file)} ({sizeOf(model.file, model.approx_bytes)})…
                  </button>
                )}
                {model && model.downloaded && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={p.onStart}
                    disabled={!model.fits_in_memory}
                  >
                    {done ? "Test again" : "Start the test"}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function OverrideNote({ o }: { o: MentorOverride }) {
  return (
    <p>
      You chose {nameOf(o.model_file)} as your mentor after a test ({o.tokens_per_second} tokens a second), and
      Journeyman serves it in place of the estimate. Settings can undo that choice.
    </p>
  );
}

/**
 * The dialog with the app behind it: it reads the estimate, starts and cancels the test, and hears its progress.
 * `downloaderOpen` going false (the downloader closed) reads the estimate again, so a model just downloaded shows so.
 */
export function MentorTestModal({
  onClose,
  onDownload,
  downloaderOpen,
  onChoiceChanged,
}: {
  onClose: () => void;
  onDownload: (file: string) => void;
  downloaderOpen: boolean;
  onChoiceChanged: () => void;
}) {
  const [estimate, setEstimate] = useState<TestEstimate | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [run, setRun] = useState<RunState>({ status: "idle" });
  const [chosen, setChosen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const runRef = useRef(run);
  useEffect(() => {
    runRef.current = run;
  });

  useEffect(() => {
    if (downloaderOpen) return;
    invoke<TestEstimate>("mentor_test_estimate")
      .then((e) => {
        setEstimate(e);
        setSelected((s) => s ?? firstChoice(e));
      })
      .catch((e: unknown) => {
        // The learner reads a plain sentence; the cause goes to the log, which Report a Problem attaches.
        console.warn("mentor_test_estimate failed:", e);
        setError(
          "Journeyman could not read this computer's details just now, so it cannot run the test. Close this and try again, and if it happens again, Help > Report a Problem sends us the details.",
        );
      });
  }, [downloaderOpen]);

  useEffect(() => {
    let gone = false;
    const offs: (() => void)[] = [];
    const on = <T,>(name: string, handler: (e: { payload: T }) => void) =>
      listen<T>(name, handler)
        .then((off) => (gone ? off() : offs.push(off)))
        .catch(() => undefined);
    void on<{ phase: Phase; elapsed_ms: number; tokens: number }>("mentor-test-progress", (e) =>
      setRun({ status: "running", phase: e.payload.phase, elapsedMs: e.payload.elapsed_ms, tokens: e.payload.tokens }),
    );
    void on<{ model_file: string; outcome: Outcome; mentor_resumed: boolean; provenance: AiProvenance | null }>(
      "mentor-test-done",
      (e) => {
        const p = e.payload;
        // Signing failed: the answer is still marked as AI-generated, unsigned, as a mentor answer is (G9).
        const provenance =
          p.outcome.kind === "finished"
            ? (p.provenance ?? unsignedProvenance(stemOf(p.model_file), new Date().toISOString()))
            : undefined;
        setRun({
          status: "done",
          modelFile: p.model_file,
          outcome: p.outcome,
          mentorResumed: p.mentor_resumed,
          provenance,
        });
      },
    );
    return () => {
      gone = true;
      offs.forEach((off) => off());
      // Closed while a test runs: the test stops with the dialog.
      if (runRef.current.status === "running" || runRef.current.status === "starting")
        void invoke("cancel_mentor_test").catch(() => undefined);
    };
  }, []);

  const start = () => {
    if (!selected) return;
    setError(null);
    setChosen(null);
    setRun({ status: "starting" });
    invoke("start_mentor_test", { modelFile: selected }).catch((e: unknown) => {
      setRun({ status: "idle" });
      setError(String(e));
    });
  };
  const cancel = () => void invoke("cancel_mentor_test").catch(() => undefined);
  const use = (file: string) => {
    setError(null);
    invoke("use_tested_model_as_mentor", { modelFile: file })
      .then(() => {
        setChosen(file);
        onChoiceChanged();
        return invoke<TestEstimate>("mentor_test_estimate").then(setEstimate);
      })
      .catch((e: unknown) => setError(String(e)));
  };

  return (
    <MentorTestView
      estimate={estimate}
      selected={selected}
      onSelect={setSelected}
      run={run}
      chosen={chosen}
      error={error}
      onStart={start}
      onCancel={cancel}
      onDownload={onDownload}
      onUse={use}
      onClose={onClose}
    />
  );
}
