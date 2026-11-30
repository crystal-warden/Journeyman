import type { ToolchainManifest } from "../../flows/toolchain";

export function WelcomeBanner({
  show,
  toolchain,
  mentorAvailable = false,
  hasLessons = true,
  onDismiss,
}: {
  show: boolean;
  toolchain: ToolchainManifest | null;
  /** A local mentor model can run on this device (not the floor tier). */
  mentorAvailable?: boolean;
  /** The pack brings guided lessons; a book-only pack has no lesson to point at. */
  hasLessons?: boolean;
  onDismiss: () => void;
}) {
  if (!show) return null;
  return (
    <div
      role="note"
      aria-label="Getting started"
      style={{
        display: "flex",
        alignItems: "center",
        gap: "12px",
        padding: "8px 14px",
        fontSize: "0.85rem",
        background: "var(--bg-panel)",
        borderBottom: "1px solid var(--border-color)",
        color: "var(--text-secondary)",
      }}
    >
      <span aria-hidden="true">👋</span>
      <span style={{ flex: 1 }}>
        <strong style={{ color: "var(--text-primary)" }}>New here?</strong>{" "}
        {hasLessons ? (
          <>
            The <strong>lesson</strong> on the right says what to do next.{" "}
          </>
        ) : null}
        <strong>Read</strong> the book on the left,{" "}
        {toolchain ? (
          <>
            <strong>write</strong> code in the editor, and <strong>run</strong> it in the terminal below.{" "}
          </>
        ) : null}
        {/* The Stuck? panel works on every device with no model, so it is what the banner points at first; the mentor
            is named only where one can run. */}
        {hasLessons ? (
          <>
            Stuck? The <strong>Stuck?</strong> panel under the lesson starts with what went wrong.{" "}
            {mentorAvailable ? (
              <>
                You can also <strong>ask</strong> the mentor.{" "}
              </>
            ) : null}
          </>
        ) : mentorAvailable ? (
          <>
            Questions? <strong>Ask</strong> the mentor.{" "}
          </>
        ) : null}
        ⌘S / Ctrl-S saves; ⌘F / Ctrl-F finds &amp; replaces.
      </span>
      <button
        className="btn"
        style={{ padding: "2px 12px", fontSize: "0.8rem" }}
        onClick={onDismiss}
        aria-label="Got it, dismiss the getting-started note"
      >
        Got it
      </button>
    </div>
  );
}
