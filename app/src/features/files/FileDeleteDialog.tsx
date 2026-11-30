import React from "react";
import { useDialogFocus } from "../app/useDialogFocus";

function getUtcStamp(): string {
  const d = new Date();
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const min = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${yyyy}${mm}${dd}-${hh}${min}${ss}`;
}

interface FileDeleteDialogProps {
  deletingNode: { path: string; isFolder: boolean };
  deleteError: string | null;
  cancelDeleteRef: React.RefObject<HTMLButtonElement | null>;
  onCancel: () => void;
  onConfirmDelete: () => Promise<void>;
}

function DeleteNoticeMessage({ deletingNode }: { deletingNode: { path: string; isFolder: boolean } }) {
  if (deletingNode.path === "archive" || deletingNode.path.startsWith("archive/")) {
    return (
      <>
        Delete <strong>"{deletingNode.path}"</strong>? This cannot be undone.
      </>
    );
  }
  return (
    <>
      Delete {deletingNode.isFolder ? "folder" : "file"} <strong>"{deletingNode.path}"</strong>? It will be moved to{" "}
      <code>
        archive/deleted-{getUtcStamp()}/{deletingNode.path}
      </code>
      .
    </>
  );
}

function FileDeleteButtons({
  cancelDeleteRef,
  onCancel,
  onConfirmDelete,
  path,
}: {
  cancelDeleteRef: React.RefObject<HTMLButtonElement | null>;
  onCancel: () => void;
  onConfirmDelete: () => Promise<void>;
  path: string;
}) {
  return (
    <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
      <button
        ref={cancelDeleteRef}
        className="btn"
        style={{ padding: "2px 10px", fontSize: "0.8rem" }}
        onClick={onCancel}
        aria-label="Cancel deletion"
      >
        Cancel
      </button>
      <button
        className="btn btn-danger"
        style={{ padding: "2px 10px", fontSize: "0.8rem" }}
        onClick={onConfirmDelete}
        aria-label={`Delete ${path}`}
      >
        Delete
      </button>
    </div>
  );
}

export function FileDeleteDialog({
  deletingNode,
  deleteError,
  cancelDeleteRef,
  onCancel,
  onConfirmDelete,
}: FileDeleteDialogProps) {
  const ref = useDialogFocus(onCancel);
  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label="Confirm Deletion"
      style={{
        margin: "8px 0",
        padding: "10px",
        background: "var(--bg-panel)",
        border: "1px solid var(--border-color)",
        borderRadius: "6px",
        fontSize: "0.8rem",
      }}
    >
      <div style={{ marginBottom: "8px", lineHeight: 1.4, overflowWrap: "anywhere" }}>
        <DeleteNoticeMessage deletingNode={deletingNode} />
      </div>
      {deleteError && (
        <div
          role="status"
          style={{
            fontSize: "0.75rem",
            color: "var(--warning-color)",
            marginBottom: "8px",
          }}
        >
          {deleteError}
        </div>
      )}
      <FileDeleteButtons
        cancelDeleteRef={cancelDeleteRef}
        onCancel={onCancel}
        onConfirmDelete={onConfirmDelete}
        path={deletingNode.path}
      />
    </div>
  );
}
