import React, { useState } from "react";

interface CommitBarProps {
  commitBarOpen: boolean;
  setCommitBarOpen: React.Dispatch<React.SetStateAction<boolean>>;
  onCommitToRecord: (message: string) => Promise<{ manifestHash: string; compile: string }>;
}

function formatCommitVerdict(compile: string): string {
  if (compile === "ok") return "compiled";
  if (compile === "failed") return "compile FAILED";
  return "unverified";
}

function useCommitToRecordState(
  setCommitBarOpen: React.Dispatch<React.SetStateAction<boolean>>,
  onCommitToRecord: (message: string) => Promise<{ manifestHash: string; compile: string }>,
) {
  const [commitMessage, setCommitMessage] = useState("");
  const [commitBusy, setCommitBusy] = useState(false);
  const [commitStatus, setCommitStatus] = useState<string | null>(null);

  const handleCommit = async () => {
    const message = commitMessage.trim();
    if (!message || commitBusy) return;
    setCommitBusy(true);
    try {
      const { manifestHash, compile } = await onCommitToRecord(message);
      setCommitStatus(`Committed ${manifestHash.slice(0, 12)}… (${formatCommitVerdict(compile)}) — "${message}"`);
      setCommitMessage("");
      setCommitBarOpen(false);
    } catch (e) {
      // The reason matters to the learner: a workspace too large to snapshot is something they can fix.
      setCommitStatus(`Commit failed, nothing was recorded: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setCommitBusy(false);
    }
  };

  return { commitMessage, setCommitMessage, commitBusy, commitStatus, handleCommit };
}

function CommitFormBar({
  commitMessage,
  setCommitMessage,
  handleCommit,
  commitBusy,
}: {
  commitMessage: string;
  setCommitMessage: (val: string) => void;
  handleCommit: () => Promise<void>;
  commitBusy: boolean;
}) {
  return (
    <div
      style={{
        display: "flex",
        gap: "8px",
        padding: "6px 10px",
        borderBottom: "1px solid var(--border-color)",
        background: "var(--bg-main)",
        alignItems: "center",
      }}
    >
      <input
        type="text"
        value={commitMessage}
        onChange={(e) => setCommitMessage(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void handleCommit();
        }}
        placeholder="Commit message (what does this code do?)"
        aria-label="Commit message"
        style={{ flex: 1, fontSize: "0.8rem", padding: "4px 8px" }}
      />
      <button
        className="btn btn-primary"
        style={{ padding: "4px 10px", fontSize: "0.78rem" }}
        onClick={() => void handleCommit()}
        disabled={commitBusy || !commitMessage.trim()}
        aria-label="Commit the workspace with this message"
      >
        {commitBusy ? "Verifying…" : "Commit"}
      </button>
    </div>
  );
}

// Commit-to-Record UI: a message bar revealed on demand, and the last outcome announced.
export function CommitBar({ commitBarOpen, setCommitBarOpen, onCommitToRecord }: CommitBarProps) {
  const { commitMessage, setCommitMessage, commitBusy, commitStatus, handleCommit } = useCommitToRecordState(
    setCommitBarOpen,
    onCommitToRecord,
  );

  return (
    <>
      {commitBarOpen && (
        <CommitFormBar
          commitMessage={commitMessage}
          setCommitMessage={setCommitMessage}
          handleCommit={handleCommit}
          commitBusy={commitBusy}
        />
      )}
      {/* The outcome is announced, not implied — a screen-reader user hears the same fact. */}
      {commitStatus && (
        <div
          role="status"
          aria-live="polite"
          style={{
            padding: "4px 10px",
            fontSize: "0.75rem",
            color: "var(--text-secondary)",
            borderBottom: "1px solid var(--border-color)",
          }}
        >
          {commitStatus}
        </div>
      )}
    </>
  );
}
