import { useEffect, useRef, useState } from "react";
import type { FontSize, Theme } from "../../types";
import { useDialogFocus } from "../app/useDialogFocus";
import { offlineReason } from "../app/workOffline";
import { statusLabel, type MentorStatus } from "../mentor/mentorStatus";
import { THEME_CHOICES, TEXT_SIZE_CHOICES, swatchesFor } from "./themeSwatches";

/** Whether the open edition and this computer have a local mentor at all. */
export type SetupMentor = "edition-none" | "device-none" | "available";

type StepId = "style" | "mentor" | "ready";

export interface SetupScreenProps {
  theme: Theme;
  setTheme: (t: Theme) => void;
  fontSize: FontSize;
  setFontSize: (s: FontSize) => void;
  /** "edition-none" skips the mentor step; "device-none" says so in a sentence and moves on. */
  mentor: SetupMentor;
  /** The mentor's model: its name and download size (modelInfo.ts). */
  model: { name: string; size: string };
  /** What the app says the mentor is doing; null outside the app. */
  status: MentorStatus | null;
  isDownloading: boolean;
  /** How far the download is, 0 to 100, once it has said. */
  downloadPercent: number | null;
  downloadComplete: boolean;
  downloadError: string | null;
  /** Start the download (the existing downloader). Called only from the Download button. */
  onDownload: () => void;
  /** Setup is over: `startLesson` when the learner chose "Start the first lesson". */
  onFinish: (startLesson: boolean) => void;
  /** False for a pack with no lessons: the copy leaves lessons out and there is no first lesson to start. */
  hasLessons?: boolean;
  /** Whether the reader has turned the mentor on. It ships off; defaults to on for callers that do not say. */
  mentorOn?: boolean;
  onTurnOnMentor?: () => void;
}

const STEP_TITLES: Record<StepId, string> = { style: "Make it yours", mentor: "Your mentor", ready: "Ready" };

/** Whether the mentor's model is on this computer already, from what the app says and what a download here finished. */
function modelOnDisk(status: MentorStatus | null, downloadComplete: boolean): boolean {
  return downloadComplete || (status !== null && ["starting", "ready", "stopped"].includes(status.state));
}

function ThemeTile({
  value,
  label,
  checked,
  onChange,
}: {
  value: Theme;
  label: string;
  checked: boolean;
  onChange: () => void;
}) {
  const id = `setup-theme-${value}`;
  return (
    <label htmlFor={id} className={`setup-tile${checked ? " selected" : ""}`}>
      <input type="radio" id={id} name="setup-theme" checked={checked} onChange={onChange} />
      <span className="setup-swatch" aria-hidden="true">
        {swatchesFor(value).map((s, i) => (
          <span key={i} className="setup-swatch-half" style={{ background: s.page }}>
            <span className="setup-swatch-panel" style={{ background: s.panel, color: s.text }}>
              Aa
            </span>
            <span className="setup-swatch-accent" style={{ background: s.accent }} />
          </span>
        ))}
      </span>
      <span className="setup-tile-name">{label}</span>
    </label>
  );
}

function StyleStep({
  theme,
  setTheme,
  fontSize,
  setFontSize,
}: Pick<SetupScreenProps, "theme" | "setTheme" | "fontSize" | "setFontSize">) {
  return (
    <>
      <p>Pick how Journeyman looks. The choice applies as you make it, and Settings changes it at any time.</p>
      <fieldset className="setup-fieldset">
        <legend>Theme</legend>
        <div className="setup-tiles">
          {THEME_CHOICES.map((t) => (
            <ThemeTile
              key={t.value}
              value={t.value}
              label={t.label}
              checked={theme === t.value}
              onChange={() => setTheme(t.value)}
            />
          ))}
        </div>
      </fieldset>
      <fieldset className="setup-fieldset">
        <legend>Text size</legend>
        <div className="setup-sizes">
          {TEXT_SIZE_CHOICES.map((s) => (
            <span key={s.value} className="setup-size">
              <input
                type="radio"
                id={`setup-size-${s.value}`}
                name="setup-size"
                checked={fontSize === s.value}
                onChange={() => setFontSize(s.value)}
              />
              <label htmlFor={`setup-size-${s.value}`}>{s.label}</label>
            </span>
          ))}
        </div>
      </fieldset>
    </>
  );
}

function MentorStep(p: SetupScreenProps & { onNext: () => void }) {
  if (p.mentor === "device-none") {
    return (
      <p>
        This computer is not set up to run a local mentor, so none is offered here.{" "}
        {p.hasLessons === false ? "The reading" : "The lessons, the reading"} and the Stuck? panel work without one.
      </p>
    );
  }
  if (p.mentorOn === false) {
    return (
      <div data-qa="setup-mentor-off">
        <p>
          The mentor is off. It is an AI that answers on this computer, and you can use Journeyman without it. Nothing
          for it is downloaded unless you turn it on and then ask.
        </p>
        {p.onTurnOnMentor && (
          <div className="setup-actions">
            <button type="button" className="btn" onClick={p.onTurnOnMentor}>
              Turn the mentor on
            </button>
          </div>
        )}
      </div>
    );
  }
  const onDisk = modelOnDisk(p.status, p.downloadComplete);
  return (
    <>
      <p>The mentor is an AI, not a person. It answers on this computer, and nothing you type leaves it.</p>
      {onDisk && !p.isDownloading && (
        <p data-qa="setup-mentor-have">
          The mentor&apos;s model ({p.model.name}) is already on this computer
          {p.status ? `. ${statusLabel(p.status)}.` : "."}
        </p>
      )}
      {!onDisk && !p.isDownloading && (
        <>
          <p data-qa="setup-mentor-offer">
            Your computer can run a local mentor ({p.model.name}, {p.model.size}). Download it now? Journeyman goes
            online for this download only because you ask.
          </p>
          <div className="setup-actions">
            <button type="button" className="btn btn-primary" onClick={p.onDownload}>
              Download ({p.model.size})
            </button>
            <button type="button" className="btn" onClick={p.onNext}>
              Not now
            </button>
          </div>
        </>
      )}
      {p.isDownloading && (
        <div data-qa="setup-mentor-progress">
          <div
            className="dl-progress-bar"
            role="progressbar"
            aria-label="Model download"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(p.downloadPercent ?? 0)}
          >
            <div className="dl-progress-fill" style={{ width: `${p.downloadPercent ?? 0}%` }} />
          </div>
          <p>
            Downloading {Math.round(p.downloadPercent ?? 0)}%. You can carry on while it downloads, and the header of
            the help column keeps the count.
          </p>
        </div>
      )}
      {/* The region stays mounted and only its text changes, so a screen reader announces an error. */}
      <div role="alert">
        {p.downloadError && (
          <p className="dl-error-message">
            {offlineReason(p.downloadError) ?? `The download failed. ${p.downloadError}`}
          </p>
        )}
      </div>
    </>
  );
}

function ReadyStep(p: SetupScreenProps) {
  const theme = THEME_CHOICES.find((t) => t.value === p.theme)?.label ?? p.theme;
  const size = TEXT_SIZE_CHOICES.find((s) => s.value === p.fontSize)?.label ?? p.fontSize;
  let mentor: string;
  if (p.mentor === "edition-none") mentor = "This edition has no mentor.";
  else if (p.mentor === "device-none") mentor = "No local mentor on this computer.";
  else if (p.mentorOn === false) mentor = "The mentor is off. You can turn it on in Settings.";
  else if (p.isDownloading)
    mentor = `The mentor's model is downloading, ${Math.round(p.downloadPercent ?? 0)}% so far.`;
  else if (modelOnDisk(p.status, p.downloadComplete)) mentor = "The mentor's model is on this computer.";
  else mentor = "The mentor's model is not downloaded. You can download it later from Settings.";
  return (
    <>
      <p>That is everything. Help, then Run Setup Again, brings this back.</p>
      <ul className="setup-summary">
        <li>The theme is {theme}.</li>
        <li>The text size is {size}.</li>
        <li>{mentor}</li>
      </ul>
    </>
  );
}

/**
 * The setup shown once, on the first launch after install (and again from Help, Run Setup Again): three steps, each
 * skippable, that set the look, say what this computer can run for a mentor and offer its download, then start the
 * first lesson (a pack with no lessons has none, so it only finishes). A modal dialog, so keyboard focus stays in it, and focus moves to each step's heading as the step
 * changes so a screen reader reads the step it has arrived at. Nothing goes online unless the learner presses Download.
 */
export function SetupScreen(props: SetupScreenProps) {
  const { mentor, onFinish, hasLessons = true } = props;
  const steps: StepId[] = mentor === "edition-none" ? ["style", "ready"] : ["style", "mentor", "ready"];
  const [index, setIndex] = useState(0);
  const step = steps[Math.min(index, steps.length - 1)];
  const last = index >= steps.length - 1;
  // Escape leaves setup (it can be run again from Help); it never abandons a download, which belongs to the app.
  const dialogRef = useDialogFocus(() => onFinish(false), "[data-setup-heading]");
  const headingRef = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => {
    // The dialog's own hook focuses the first heading on open; later steps are focused here.
    if (first.current) {
      first.current = false;
      return;
    }
    headingRef.current?.focus();
  }, [step]);
  const next = () => setIndex((i) => Math.min(i + 1, steps.length - 1));
  const back = () => setIndex((i) => Math.max(i - 1, 0));

  return (
    <div className="setup-overlay">
      <div
        ref={dialogRef}
        className="setup-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="setup-title"
        data-qa="setup-screen"
      >
        <h2 id="setup-title" ref={headingRef} tabIndex={-1} data-setup-heading>
          <span className="setup-step-count">
            Step {index + 1} of {steps.length}.{" "}
          </span>
          {STEP_TITLES[step]}
        </h2>
        <div className="setup-body">
          {step === "style" && <StyleStep {...props} />}
          {step === "mentor" && <MentorStep {...props} onNext={next} />}
          {step === "ready" && <ReadyStep {...props} />}
        </div>
        <div className="setup-nav">
          {index > 0 && (
            <button type="button" className="btn" onClick={back}>
              Back
            </button>
          )}
          {step !== "ready" && (
            <>
              <button type="button" className="btn" onClick={next}>
                Skip this step
              </button>
              <button type="button" className="btn btn-primary" onClick={next}>
                Continue
              </button>
            </>
          )}
          {last && (
            <>
              <button type="button" className={hasLessons ? "btn" : "btn btn-primary"} onClick={() => onFinish(false)}>
                Finish
              </button>
              {hasLessons && (
                <button type="button" className="btn btn-primary" onClick={() => onFinish(true)}>
                  Start the first lesson
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
