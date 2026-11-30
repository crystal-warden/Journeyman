import type { UnsafeAdvice } from "../../safety/unsafeAdvisor";

export function UnsafeAdvisorBar({ unsafeAdvice }: { unsafeAdvice: UnsafeAdvice }) {
  if (unsafeAdvice.findings.length === 0) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="ide-statusbar-item"
      style={{
        display: "block",
        padding: "6px 10px",
        borderTop: "1px solid var(--border-color)",
        background: "var(--bg-main)",
        fontSize: "0.75rem",
        lineHeight: 1.5,
      }}
    >
      <strong style={{ color: "var(--warning-color)" }}>Uses unsafe Rust</strong>{" "}
      <span style={{ color: "var(--text-secondary)" }}>{unsafeAdvice.summary}</span>
      <ul style={{ margin: "4px 0 0 16px", padding: 0 }}>
        {unsafeAdvice.findings.map((f) => (
          <li key={`${f.kind}-${f.line}`} style={{ color: "var(--text-secondary)" }}>
            Line {f.line}: {f.note}
          </li>
        ))}
      </ul>
    </div>
  );
}
