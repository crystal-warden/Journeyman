import { useState } from "react";
import type { MentorModelInfo } from "./modelInfo";
import { TrainingDataLink } from "./MentorModelChoice";

/**
 * Who made the mentor's model, under what terms, and where it comes from, shown before it is downloaded (the
 * download offer, Settings). The license reads in place, from the text bundled with the app, so the terms reach the
 * learner offline and before a byte is fetched; the publisher's own page is named beside it as plain text, since a
 * link in the app's window would take the window itself away from the course.
 */
export function ModelProvenance({ model, initiallyOpen = false }: { model: MentorModelInfo; initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <div className="model-provenance">
      <dl className="model-provenance-facts">
        <dt>Model</dt>
        <dd>{model.name}</dd>
        <dt>Publisher</dt>
        <dd>{model.maker}</dd>
        <dt>License</dt>
        <dd>
          {model.license}{" "}
          <button
            type="button"
            className="dl-details-toggle model-license-toggle"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            {open ? "Hide the license" : "Read the license"}
          </button>
          <span className="model-license-url">
            Published at <code>{model.licenseUrl}</code>
          </span>
        </dd>
        <dt>Training data</dt>
        <dd>
          {model.trainingData} <TrainingDataLink model={model} />
        </dd>
        <dt>Source</dt>
        <dd>
          <code>{model.source}</code> ({model.quantization})
        </dd>
        <dt>Size</dt>
        <dd>{model.size}</dd>
      </dl>
      {open && (
        <pre className="model-license-text" tabIndex={0} aria-label={`${model.license} license of ${model.name}`}>
          {model.licenseText}
        </pre>
      )}
    </div>
  );
}
