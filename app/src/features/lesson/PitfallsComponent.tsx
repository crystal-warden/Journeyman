import { useState } from "react";
import type { ContentBankEntry } from "../../types";
import { SpeakableCode } from "../editor/SpeakableCode";
import { useCodeLanguage } from "../../a11y/codeLanguageContext";

export function PitfallsComponent({ pitfalls }: { pitfalls: NonNullable<ContentBankEntry["pitfalls"]> }) {
  const language = useCodeLanguage();
  const [pitfallIdx, setPitfallIdx] = useState(0);

  const pitfall = pitfalls[pitfallIdx];
  if (!pitfall) return null;

  const mistake = pitfall.common_mistake || pitfall.mistake || "Common Mistake";
  const why = pitfall.why_it_happens || pitfall.why || "Why it happens";
  const fix = pitfall.how_to_fix || pitfall.fix || "How to fix";

  return (
    <div className="pitfalls-container" style={{ marginBottom: "16px" }}>
      <div
        style={{
          fontSize: "0.85rem",
          fontWeight: 600,
          color: "var(--warning-color)",
          marginBottom: "8px",
        }}
      >
        ⚠️ Common Pitfall ({pitfallIdx + 1} of {pitfalls.length})
      </div>

      <div
        style={{
          background: "var(--error-bg)",
          borderLeft: "3px solid var(--error-color)",
          padding: "10px 12px",
          borderRadius: "4px",
          marginBottom: "8px",
        }}
      >
        <strong style={{ color: "var(--error-color)", fontSize: "0.82rem" }}>❌ The Common Mistake:</strong>
        <p
          style={{
            fontSize: "0.85rem",
            color: "var(--text-primary)",
            marginTop: "4px",
            lineHeight: "1.4",
          }}
        >
          {mistake}
        </p>
      </div>

      <div
        style={{
          background: "var(--warning-bg)",
          borderLeft: "3px solid var(--warning-color)",
          padding: "10px 12px",
          borderRadius: "4px",
          marginBottom: "8px",
        }}
      >
        <strong style={{ color: "var(--warning-color)", fontSize: "0.82rem" }}>🤔 Why It Happens:</strong>
        <p
          style={{
            fontSize: "0.85rem",
            color: "var(--text-primary)",
            marginTop: "4px",
            lineHeight: "1.4",
          }}
        >
          {why}
        </p>
      </div>

      <div
        style={{
          background: "var(--success-bg)",
          borderLeft: "3px solid var(--success-color)",
          padding: "10px 12px",
          borderRadius: "4px",
          marginBottom: "12px",
        }}
      >
        <strong style={{ color: "var(--success-color)", fontSize: "0.82rem" }}>✅ How To Fix It:</strong>
        <SpeakableCode
          code={fix}
          language={language}
          style={{
            background: "var(--bg-main)",
            padding: "8px",
            borderRadius: "4px",
            fontSize: "0.8rem",
            marginTop: "4px",
            overflowX: "auto",
          }}
        />
      </div>

      {pitfalls.length > 1 && (
        <div style={{ display: "flex", gap: "8px" }}>
          <button
            className="btn"
            disabled={pitfallIdx === 0}
            onClick={() => setPitfallIdx((i) => i - 1)}
            style={{ fontSize: "0.78rem", padding: "4px 8px" }}
          >
            ← Prev Pitfall
          </button>
          <button
            className="btn"
            disabled={pitfallIdx === pitfalls.length - 1}
            onClick={() => setPitfallIdx((i) => i + 1)}
            style={{ fontSize: "0.78rem", padding: "4px 8px" }}
          >
            Next Pitfall →
          </button>
        </div>
      )}
    </div>
  );
}
