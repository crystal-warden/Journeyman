import { useState } from "react";
import { stripPrompts } from "../reader/copyCode";
import type { ContentBankEntry } from "../../types";
import { SpeakableCode } from "../editor/SpeakableCode";
import { useCodeLanguage } from "../../a11y/codeLanguageContext";

export function WorkedExamplesComponent({ examples }: { examples: NonNullable<ContentBankEntry["worked_examples"]> }) {
  const language = useCodeLanguage();
  const [exIdx, setExIdx] = useState(0);
  const [copied, setCopied] = useState(false);

  const item = examples[exIdx];
  if (!item) return null;

  const title = item.title || item.scenario || "Worked Example";
  const code = item.code || item.code_snippet || "";
  const explanation = item.explanation || "";

  // The example goes to the clipboard, never into a workspace file: writing it into the editor overwrote nothing
  // useful in a Python workspace (it targeted the Rust pack's src/main.rs) and would overwrite the learner's own work
  // if pointed at their file. The learner pastes it where they choose; an interactive example's prompts and output
  // are left out, as in the reading.
  const handleCopy = () => {
    void navigator.clipboard
      ?.writeText(stripPrompts(code))
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => setCopied(false));
  };

  return (
    <div className="worked-examples-container" style={{ marginBottom: "16px" }}>
      <div
        style={{
          fontSize: "0.85rem",
          fontWeight: 600,
          color: "var(--accent-color)",
          marginBottom: "8px",
        }}
      >
        💡 Worked Example ({exIdx + 1} of {examples.length})
      </div>

      <p
        style={{
          fontSize: "0.88rem",
          fontWeight: 600,
          color: "var(--text-primary)",
          marginBottom: "8px",
        }}
      >
        {title}
      </p>

      {code && (
        <div style={{ marginBottom: "10px" }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: "4px",
            }}
          >
            <span style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>Code:</span>
            <button
              className="btn btn-primary"
              onClick={handleCopy}
              style={{ fontSize: "0.72rem", padding: "2px 8px" }}
            >
              {copied ? "✓ Copied" : "Copy the example"}
            </button>
          </div>
          <SpeakableCode
            code={code}
            language={language}
            style={{
              background: "var(--bg-main)",
              padding: "10px",
              borderRadius: "6px",
              fontSize: "0.82rem",
              overflowX: "auto",
            }}
          />
        </div>
      )}

      {explanation && (
        <div
          style={{
            background: "var(--accent-bg)",
            borderLeft: "3px solid var(--accent-color)",
            padding: "10px 12px",
            borderRadius: "4px",
            marginBottom: "12px",
            fontSize: "0.83rem",
            lineHeight: "1.4",
          }}
        >
          📝 <strong>Explanation:</strong> {explanation}
        </div>
      )}

      {examples.length > 1 && (
        <div style={{ display: "flex", gap: "8px" }}>
          <button
            className="btn"
            disabled={exIdx === 0}
            onClick={() => setExIdx((i) => i - 1)}
            style={{ fontSize: "0.78rem", padding: "4px 8px" }}
          >
            ← Prev Example
          </button>
          <button
            className="btn"
            disabled={exIdx === examples.length - 1}
            onClick={() => setExIdx((i) => i + 1)}
            style={{ fontSize: "0.78rem", padding: "4px 8px" }}
          >
            Next Example →
          </button>
        </div>
      )}
    </div>
  );
}
