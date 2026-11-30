import { useState } from "react";
import { detectAiText, watermarkVerdict, type AiDetection } from "../mentor/aiMarking";
import { useDialogFocus } from "./useDialogFocus";

/**
 * Help > Check AI-Generated Text: paste text and learn whether this app's mentor wrote it, whole or as an excerpt,
 * and whether its signature still holds (EU AI Act Art. 50(2), detectability), and
 * whether its words carry the mentor's watermark, which needs no log. Nothing is sent anywhere.
 */
export function CheckAiTextModal({ onClose }: { onClose: () => void }) {
  const ref = useDialogFocus(onClose);
  const [text, setText] = useState("");
  const [result, setResult] = useState<AiDetection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const check = async () => {
    setError(null);
    try {
      setResult(await detectAiText(text));
    } catch (e) {
      setResult(null);
      setError(`The check could not run: ${String(e)}`);
    }
  };
  const verdict = (r: AiDetection) => `${logVerdict(r)} ${watermarkVerdict(r.watermark)}`;
  const logVerdict = (r: AiDetection) => {
    if (!r.found) return "This computer's mentor did not write this text, or not since its log began.";
    const when = r.provenance?.created ? new Date(r.provenance.created).toLocaleString() : "an unknown time";
    const how = r.whole ? "This is an answer" : "This is part of an answer";
    const signed = r.signatureValid
      ? "and its signature holds"
      : "but its record has been altered, so its signature does not hold";
    return `${how} the mentor gave on this computer on ${when}${r.provenance?.model ? `, written by ${r.provenance.model}` : ""}, ${signed}.`;
  };
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="check-ai-title">
      <div className="modal-content settings-content" ref={ref}>
        <div className="modal-header">
          <h2 id="check-ai-title" className="settings-title">
            Check AI-Generated Text
          </h2>
          <button
            type="button"
            className="btn btn-icon-only"
            onClick={onClose}
            aria-label="Close Check AI-Generated Text"
          >
            ✕
          </button>
        </div>
        <div className="modal-body settings-body">
          <p>
            Paste text to learn whether the mentor on this computer wrote it, and whether its words carry the watermark
            every Journeyman mentor writes into its answers. Every answer is also signed and kept in a log on this
            computer, and the check reads only that log and the text.
          </p>
          <label htmlFor="check-ai-text">Text to check</label>
          <textarea
            id="check-ai-text"
            aria-label="Text to check"
            rows={6}
            style={{ width: "100%" }}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <div style={{ marginTop: "8px" }}>
            <button type="button" className="btn btn-primary" onClick={check} disabled={!text.trim()}>
              Check
            </button>
          </div>
          <p role="status" aria-live="polite">
            {error ?? (result ? verdict(result) : "")}
          </p>
        </div>
      </div>
    </div>
  );
}
