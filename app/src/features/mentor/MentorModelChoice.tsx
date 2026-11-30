import { modelByFile, type MentorModelInfo } from "./modelInfo";
import { openModelDocs, useModelChoices, type ModelChoices } from "./modelChoices";

/**
 * The mentor model, chosen among the ones that passed the mentor evaluation. A person with concerns about what a model
 * was trained on can pick another that this computer is offered; nothing else is a choice (no free-form model, no
 * settings, no prompt). The model recommended for the computer is chosen until they pick another, and is marked. Each
 * model says who made it, under what license, how big it is and what its maker has published about its training data,
 * with a link to the maker's own documentation.
 */

/** The link to a model's training data documentation: a real link that opens the page in the web browser, with the
 *  address written out beside it so it can be read, and copied, offline. */
export function TrainingDataLink({ model }: { model: MentorModelInfo }) {
  return (
    <>
      <a
        href={model.docsUrl}
        target="_blank"
        rel="noopener noreferrer"
        aria-label={`Training data documentation for ${model.name}: ${model.docsLabel}, opens in your web browser`}
        onClick={(e) => {
          e.preventDefault();
          openModelDocs(model.file, model.docsUrl);
        }}
      >
        {model.docsLabel}
      </a>{" "}
      <span className="model-choice-url">
        (<code>{model.docsUrl.replace(/^https:\/\//, "")}</code>)
      </span>
    </>
  );
}

export interface MentorModelChoiceViewProps {
  choices: ModelChoices | null;
  onChoose: (file: string) => void;
  /** A choice is being saved. */
  pending?: boolean;
  error?: string | null;
  /** Start the download of the chosen model, when it is not on this computer yet. */
  onDownload?: () => void;
  /** Keeps the ids unique when the picker is on the page twice. */
  idPrefix?: string;
}

/** The picker's markup with every state passed in, so its tests need no app behind it. */
export function MentorModelChoiceView({
  choices,
  onChoose,
  pending = false,
  error = null,
  onDownload,
  idPrefix = "mentor-model",
}: MentorModelChoiceViewProps) {
  if (!choices || choices.offered.length === 0) return null;
  const rows = choices.offered.flatMap((file) => {
    const info = modelByFile(file);
    return info ? [info] : [];
  });
  if (rows.length === 0) return null;
  const selected = rows.find((m) => m.file === choices.selected) ?? null;
  const missing = selected !== null && !choices.downloaded.includes(selected.file);
  const several = rows.length > 1;
  const hintId = `${idPrefix}-hint`;
  const status = pending
    ? "Saving your choice…"
    : selected && several
      ? `${selected.name} is the mentor's model.` +
        (missing
          ? ` It is not on this computer yet, so the mentor keeps answering with the model it has until you download it (${selected.size}).`
          : "")
      : "";

  return (
    <fieldset className="model-choice settings-fieldset" aria-describedby={hintId}>
      <legend>Mentor model</legend>
      <p id={hintId} className="settings-hint">
        {several
          ? "These models all passed the same test of how well they teach, and each runs on this computer. They differ in who made them and in what is known about the data they learned from. Choose the one you are comfortable with."
          : "Only this model is offered on this computer. A computer with more memory for the model is offered another as well."}
      </p>
      {rows.map((m) => {
        const id = `${idPrefix}-${m.file.replace(/[^A-Za-z0-9]/g, "-")}`;
        const recommended = m.file === choices.recommended;
        const onDisk = choices.downloaded.includes(m.file);
        return (
          <div key={m.file} className="model-choice-option">
            <div className="settings-option">
              <input
                type="radio"
                name={`${idPrefix}-choice`}
                id={id}
                checked={m.file === choices.selected}
                aria-describedby={`${id}-facts`}
                onChange={() => {
                  if (!pending) onChoose(m.file);
                }}
              />
              <label htmlFor={id}>
                {m.name}
                {recommended && <span className="model-choice-badge"> (recommended for this computer)</span>}
              </label>
            </div>
            <div id={`${id}-facts`} className="model-choice-facts">
              <p>
                Made by {m.maker}. License {m.license}. {m.size} download,{" "}
                {onDisk ? "already on this computer" : "not on this computer yet"}.
              </p>
              <p>
                <strong>Training data.</strong> {m.trainingData} <TrainingDataLink model={m} />
              </p>
            </div>
          </div>
        );
      })}
      {/* Both regions stay mounted and only their text changes, so a screen reader announces the result of a choice. */}
      <div role="status" aria-live="polite" className="settings-hint">
        {status && <p>{status}</p>}
      </div>
      {missing && onDownload && !pending && (
        <button type="button" className="btn" onClick={onDownload}>
          Download {selected.name} ({selected.size})
        </button>
      )}
      <div role="alert">{error && <p className="dl-error-message">{error}</p>}</div>
    </fieldset>
  );
}

/** The picker for this computer, reading and saving the choice through the app. */
export function MentorModelChoice(props: Pick<MentorModelChoiceViewProps, "onDownload" | "idPrefix">) {
  const { choices, choose, pending, error } = useModelChoices();
  return (
    <MentorModelChoiceView
      choices={choices}
      onChoose={(f) => void choose(f)}
      pending={pending}
      error={error}
      {...props}
    />
  );
}
