import type React from "react";

interface FileTreeHeaderProps {
  newFileButtonRef?: React.Ref<HTMLButtonElement>;
  onStartNewFile: () => void;
  onStartNewFolder: () => void;
  onRefresh?: () => void;
}

export function FileTreeHeader({ newFileButtonRef, onStartNewFile, onStartNewFolder, onRefresh }: FileTreeHeaderProps) {
  return (
    <div
      style={{
        fontSize: "0.8rem",
        fontWeight: "bold",
        textTransform: "uppercase",
        color: "var(--text-muted)",
        marginBottom: "8px",
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
      }}
    >
      <span>Workspace Explorer</span>
      <div style={{ display: "flex", gap: "4px" }}>
        <button
          className="btn"
          ref={newFileButtonRef}
          type="button"
          style={{ padding: "0 6px", fontSize: "0.8rem", textTransform: "none" }}
          onClick={onStartNewFile}
          data-qa="file-tree-new-file"
          title="Create a new file at the top of the workspace"
        >
          <span aria-hidden="true">➕ </span>New file
        </button>
        <button
          className="btn"
          style={{ padding: "0 6px", fontSize: "0.8rem" }}
          onClick={onStartNewFolder}
          aria-label="New folder at the project root"
        >
          📁
        </button>
        <button
          className="btn"
          style={{ padding: "0 6px", fontSize: "0.8rem" }}
          onClick={() => onRefresh?.()}
          aria-label="Refresh the file list"
        >
          ↻
        </button>
      </div>
    </div>
  );
}
