import { useRef, useState } from "react";
import type { SetStateAction } from "react";
import type { Theme, FontSize } from "../../types";
import type { ReadingFont, CodeFont, TextWeight } from "../../a11y/prefClasses";
import type { StoryMode } from "../lesson/storyMode";
import { importProgressBundle, type ImportSummary } from "../../ledger/bundle";
import { downloadProgressBundle } from "../../ledger/bundleFile";
import { useDialogFocus } from "./useDialogFocus";
import { modelByStem, useMentorModel } from "../mentor/modelInfo";
import { ModelProvenance } from "../mentor/ModelProvenance";
import { MentorModelChoice } from "../mentor/MentorModelChoice";
import { NetworkFiltersSettings } from "./NetworkFilters";

/**
 * Settings (Journeyman > Settings…, ⌘,): Display, Mentor and Data in one place, replacing the header's
 * toggles and its one-click Delete My Data.
 *
 * A dialog in the main window rather than a second Tauri window. The Data actions must run in this
 * window's JavaScript: the progress import merges into the record cache, flushes the debounced stores
 * and reloads the reading-time state, and Delete My Data resets them, all held in memory here. A second
 * window has its own copies, so each action would have to be relayed back by event and its result
 * relayed again; and the browser preview the tests use cannot open a second window at all.
 * The preferences still live in localStorage and follow storage events (displayPrefs.ts), so a second
 * window, if one is ever added, stays in step.
 */

export type SettingsSection = "display" | "mentor" | "data";

export interface SettingsModalProps {
  onClose: () => void;
  /** Where focus starts: File > Restore From Backup opens on the restore button. */
  focus?: "import";
  theme: Theme;
  setTheme: (v: SetStateAction<Theme>) => void;
  fontSize: FontSize;
  setFontSize: (v: SetStateAction<FontSize>) => void;
  readingFont: ReadingFont;
  setReadingFont: (v: SetStateAction<ReadingFont>) => void;
  codeFont: CodeFont;
  setCodeFont: (v: SetStateAction<CodeFont>) => void;
  textWeight: TextWeight;
  setTextWeight: (v: SetStateAction<TextWeight>) => void;
  reducedMotion: boolean;
  setReducedMotion: (v: SetStateAction<boolean>) => void;
  storyMode: StoryMode;
  setStoryMode: (mode: StoryMode) => void;
  /** The model answering the mentor, or null when none is serving. */
  servingModel: string | null;
  isRagMode: boolean;
  setIsRagMode: (on: boolean) => void;
  /** Opens the existing model downloader. */
  onDownloadModel: () => void;
  /** False on the floor device tier, which runs no local model: no mentor settings, no download. */
  mentorAvailable?: boolean;
  /** The mentor is on. It ships off, so a reader turns it on here. Defaults to on for callers that do not say. */
  mentorEnabled?: boolean;
  setMentorEnabled?: (on: boolean) => void;
  /** The open pack is an edition without a mentor (manifest `mentor: false`), whatever this device could run. */
  packHasNoMentor?: boolean;
  /** Opens the existing Delete My Data confirmation. */
  onDeleteData: () => void;
  /** The model the learner chose as the mentor after testing this computer (mentor_test.rs), or null for the estimate. */
  mentorOverride?: { name: string; tokensPerSecond: number } | null;
  /** Undo that choice: the estimate decides again. */
  onUndoOverride?: () => void;
  /** Work offline (workOffline.ts): every request the app makes to the network is refused while it is on. The learner
   * sees it the other way round, as "Network connection", checked while Work offline is off. */
  workOffline?: boolean;
  setWorkOffline?: (on: boolean) => void;
  /** Why the choice could not be kept for the next launch, if it could not. */
  workOfflineSaveError?: string | null;
  /** Opens Report a Problem, which lists the crash reports on this computer. */
  onViewCrashReports?: () => void;
}

function RadioRow<T extends string>({
  name,
  value,
  options,
  onChange,
}: {
  name: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="settings-options">
      {options.map((o) => (
        <span key={o.value} className="settings-option">
          <input
            type="radio"
            id={`settings-${name}-${o.value}`}
            name={`settings-${name}`}
            checked={value === o.value}
            onChange={() => onChange(o.value)}
          />
          <label htmlFor={`settings-${name}-${o.value}`}>{o.label}</label>
        </span>
      ))}
    </div>
  );
}

function DisplaySection(p: SettingsModalProps) {
  return (
    <section className="settings-section" aria-labelledby="settings-display-heading">
      <h3 id="settings-display-heading">Display</h3>
      <fieldset className="settings-fieldset">
        <legend>Theme</legend>
        <RadioRow
          name="theme"
          value={p.theme}
          onChange={p.setTheme}
          options={[
            { value: "system", label: "System" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
            { value: "high-contrast", label: "High Contrast" },
            { value: "basalt", label: "Basalt" },
            { value: "aurora", label: "Aurora" },
            { value: "nightshade", label: "Nightshade" },
            { value: "pastel-prism", label: "Pastel Prism" },
            { value: "tessera", label: "Tessera" },
            { value: "nishiki", label: "Nishiki" },
          ]}
        />
      </fieldset>
      <fieldset className="settings-fieldset">
        <legend>Text size</legend>
        <RadioRow
          name="text-size"
          value={p.fontSize}
          onChange={p.setFontSize}
          options={[
            { value: "normal", label: "Actual size" },
            { value: "large", label: "Large" },
            { value: "larger", label: "150%" },
            { value: "largest", label: "200%" },
          ]}
        />
      </fieldset>
      <fieldset className="settings-fieldset">
        <legend>Reading font</legend>
        <RadioRow
          name="reading-font"
          value={p.readingFont}
          onChange={p.setReadingFont}
          options={[
            { value: "inter", label: "Inter" },
            { value: "atkinson", label: "Atkinson Hyperlegible" },
            { value: "lexend", label: "Lexend" },
            { value: "opendyslexic", label: "OpenDyslexic" },
            { value: "source-serif", label: "Source Serif" },
          ]}
        />
      </fieldset>
      <fieldset className="settings-fieldset">
        <legend>Code font</legend>
        <RadioRow
          name="code-font"
          value={p.codeFont}
          onChange={p.setCodeFont}
          options={[
            { value: "jetbrains-mono", label: "JetBrains Mono" },
            { value: "atkinson-mono", label: "Atkinson Hyperlegible Mono" },
            { value: "ibm-plex-mono", label: "IBM Plex Mono" },
            { value: "cascadia-mono", label: "Cascadia Mono" },
            { value: "source-code-pro", label: "Source Code Pro" },
          ]}
        />
      </fieldset>
      <fieldset className="settings-fieldset" aria-describedby="settings-text-weight-hint">
        <legend>Text weight</legend>
        <RadioRow
          name="text-weight"
          value={p.textWeight}
          onChange={p.setTextWeight}
          options={[
            { value: "theme", label: "Theme default" },
            { value: "regular", label: "Regular" },
            { value: "medium", label: "Medium" },
          ]}
        />
        <p id="settings-text-weight-hint" className="settings-hint">
          Theme default is Medium in Basalt, Aurora, Nightshade, Pastel Prism, Tessera and Nishiki, and Regular in
          Light, Dark and High Contrast.
        </p>
      </fieldset>
      <div className="settings-option">
        <input
          type="checkbox"
          id="settings-motion"
          checked={p.reducedMotion}
          onChange={(e) => p.setReducedMotion(e.target.checked)}
        />
        <label htmlFor="settings-motion">Reduce motion</label>
      </div>
      <fieldset className="settings-fieldset">
        <legend>Story</legend>
        <RadioRow
          name="story"
          value={p.storyMode}
          onChange={p.setStoryMode}
          options={[
            { value: "full", label: "Full" },
            { value: "brief", label: "Brief" },
          ]}
        />
        <p className="settings-hint">
          Brief folds each lesson&apos;s story into &ldquo;Why this matters&rdquo; and shows the task first.
        </p>
      </fieldset>
    </section>
  );
}

function MentorSection(p: SettingsModalProps) {
  if (p.packHasNoMentor) {
    return (
      <section className="settings-section" aria-labelledby="settings-mentor-heading">
        <h3 id="settings-mentor-heading">Mentor</h3>
        <p className="settings-hint">
          This edition has no mentor and nothing in it is generated by AI. The reader, the editor, the terminal and the
          debugger work as they always do.
        </p>
      </section>
    );
  }
  if (p.mentorAvailable === false) {
    return (
      <section className="settings-section" aria-labelledby="settings-mentor-heading">
        <h3 id="settings-mentor-heading">Mentor</h3>
        <p className="settings-hint">
          This computer runs no local mentor model: it would take the memory and cores your own programs need. Every
          lesson, the terminal, the editor and the debugger work without it.
        </p>
        <OverrideChoice {...p} />
      </section>
    );
  }
  return (
    <section className="settings-section" aria-labelledby="settings-mentor-heading">
      <h3 id="settings-mentor-heading">Mentor</h3>
      <div className="settings-option">
        <input
          type="checkbox"
          id="settings-mentor-on"
          checked={p.mentorEnabled ?? true}
          onChange={(e) => p.setMentorEnabled?.(e.target.checked)}
        />
        <label htmlFor="settings-mentor-on">Use the AI mentor</label>
      </div>
      {p.mentorEnabled === false ? (
        <p className="settings-hint" data-qa="settings-mentor-off">
          The mentor is off. Reading, the editor and the terminal work without it. Turn it on and an AI answers on this
          computer. If the model is not here yet, Settings offers its download then, and nothing downloads until you
          press the button.
        </p>
      ) : (
        <>
          <p className="settings-hint">
            {p.servingModel
              ? `Answers come from ${p.servingModel}, running on this computer.`
              : "No mentor model is running on this computer yet."}
          </p>
          <div className="settings-option">
            <input
              type="checkbox"
              id="settings-rag"
              checked={p.isRagMode}
              onChange={(e) => p.setIsRagMode(e.target.checked)}
            />
            <label htmlFor="settings-rag">Answer from the course reading</label>
          </div>
          <OverrideChoice {...p} />
          <MentorModelChoice idPrefix="settings-mentor-model" onDownload={p.onDownloadModel} />
          <MentorModelFacts servingModel={p.servingModel} />
          {!p.servingModel && !p.mentorOverride && (
            <button type="button" className="btn" onClick={p.onDownloadModel}>
              Download the mentor model…
            </button>
          )}
        </>
      )}
    </section>
  );
}

/** The learner's own choice of model after a test, with the way back to the estimate. */
function OverrideChoice(p: SettingsModalProps) {
  if (!p.mentorOverride) return null;
  return (
    <div className="settings-override">
      <p className="settings-hint">
        You chose {p.mentorOverride.name} as your mentor after testing this computer, where it wrote{" "}
        {p.mentorOverride.tokensPerSecond} tokens a second. Journeyman serves it in place of its own estimate.
      </p>
      <button type="button" className="btn" onClick={p.onUndoOverride}>
        Undo my choice and go back to the estimate
      </button>
    </div>
  );
}

/** The model answering, or the one a download would fetch, with its publisher, license and source: the terms are read
 *  here before the download is offered. A served file the catalogue does not describe (one an earlier version fetched,
 *  or JOURNEYMAN_MODEL_PATH) is named above and not described. */
function MentorModelFacts({ servingModel }: { servingModel: string | null }) {
  const next = useMentorModel();
  const model = servingModel ? modelByStem(servingModel) : next;
  if (!model) return null;
  return (
    <div className="settings-model">
      <p className="settings-hint">{servingModel ? "The model answering:" : "The model a download fetches:"}</p>
      <ModelProvenance model={model} />
    </div>
  );
}

function DataSection(p: SettingsModalProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [result, setResult] = useState<ImportSummary | null>(null);
  return (
    <section className="settings-section" aria-labelledby="settings-data-heading">
      <h3 id="settings-data-heading">Data</h3>
      {p.setWorkOffline && (
        <div className="settings-offline">
          <div className="settings-option">
            <input
              type="checkbox"
              id="settings-offline"
              checked={p.workOffline !== true}
              aria-describedby="settings-offline-hint"
              onChange={(e) => p.setWorkOffline?.(!e.target.checked)}
            />
            <label htmlFor="settings-offline">Network connection</label>
          </div>
          <p id="settings-offline-hint" className="settings-hint">
            Journeyman goes online only when you ask it to download a pack&apos;s tools or the mentor&apos;s model, or
            to check for a pack update. While this box is unchecked, it does none of these. Everything already on this
            computer keeps working.
          </p>
          {p.workOfflineSaveError && (
            <p role="alert" className="settings-hint">
              This applies until Journeyman closes, but could not be kept for next time: {p.workOfflineSaveError}
            </p>
          )}
        </div>
      )}
      <p className="settings-hint">
        Your progress stays on this computer. Save it as one private backup file to keep a copy or carry it to another
        device; restoring merges, so nothing already here is overwritten. The backup holds your mentor topics and the
        safety guard's log, so keep it to yourself; to share your work, export the practice record from File &gt;
        Practice Record.
      </p>
      <div className="settings-actions">
        <button type="button" className="btn" onClick={() => void downloadProgressBundle()}>
          Save a private backup…
        </button>
        {/* A real button opens the picker: a file input styled as a label cannot be reached by keyboard. */}
        <button type="button" id="settings-import-btn" className="btn" onClick={() => fileRef.current?.click()}>
          Restore from a backup…
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          aria-label="Private backup file to restore"
          tabIndex={-1}
          style={{ display: "none" }}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = ""; // allow importing the same file again
            if (file) void file.text().then(importProgressBundle).then(setResult);
          }}
        />
      </div>
      {result && (
        <p role="status" className="settings-hint">
          {result.ok
            ? `Imported and verified. Added ${result.sessionsAdded} session(s); your record now spans ${result.lineagesAfter} device(s).`
            : `Not imported: ${result.reason}`}
        </p>
      )}
      {p.onViewCrashReports && (
        <>
          <p className="settings-hint">
            If Journeyman crashes, or meets an error it cannot handle, it writes a crash report on this computer and
            never sends it. Report a Problem shows the reports, so you can read them, send one yourself, or delete them.
          </p>
          <div className="settings-actions">
            <button type="button" className="btn" onClick={p.onViewCrashReports}>
              View crash reports…
            </button>
          </div>
        </>
      )}
      <div className="settings-danger">
        <p className="settings-hint">
          Delete every record, preference, crash report and workspace file on this computer. You will be asked to
          confirm.
        </p>
        <button type="button" className="btn btn-danger" onClick={p.onDeleteData}>
          Delete My Data…
        </button>
      </div>
    </section>
  );
}

/** Mounted only while open, like the command palette, so its state starts fresh each time. */
export function SettingsModal(props: SettingsModalProps) {
  const ref = useDialogFocus(props.onClose, props.focus === "import" ? "#settings-import-btn" : undefined);
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <div className="modal-content settings-content" ref={ref}>
        <div className="modal-header">
          <h2 id="settings-title" className="settings-title">
            Settings
          </h2>
          <button type="button" className="btn btn-icon-only" onClick={props.onClose} aria-label="Close Settings">
            ✕
          </button>
        </div>
        <div className="modal-body settings-body">
          <DisplaySection {...props} />
          <MentorSection {...props} />
          <DataSection {...props} />
          <NetworkFiltersSettings />
        </div>
      </div>
    </div>
  );
}
