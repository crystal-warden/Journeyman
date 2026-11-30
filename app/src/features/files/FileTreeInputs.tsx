import React from "react";

interface NewFileInputProps {
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  newFileName: string;
  setNewFileName: (val: string) => void;
  submitNewFile: () => Promise<void>;
  cancelNewFile: () => void;
  newFileAt: string | null;
  createFileError: string | null;
}

export function NewFileInput({
  fileInputRef,
  newFileName,
  setNewFileName,
  submitNewFile,
  cancelNewFile,
  newFileAt,
  createFileError,
}: NewFileInputProps) {
  return (
    <div style={{ padding: "2px 0" }}>
      <input
        ref={fileInputRef}
        type="text"
        value={newFileName}
        onChange={(e) => setNewFileName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submitNewFile();
          if (e.key === "Escape") {
            e.stopPropagation();
            cancelNewFile();
          }
        }}
        placeholder="scratch.py"
        aria-invalid={createFileError ? true : undefined}
        aria-describedby={createFileError ? "new-file-error" : undefined}
        aria-label={`New file name under ${newFileAt || "the project root"}`}
        style={{ width: "90%", fontSize: "0.8rem", padding: "2px 6px" }}
      />
      {/* The region is always present so a screen reader announces the text when it appears. */}
      <div
        id="new-file-error"
        role="status"
        aria-live="polite"
        style={{ fontSize: "0.72rem", color: "var(--warning-color)" }}
      >
        {createFileError}
      </div>
    </div>
  );
}

interface NewFolderInputProps {
  folderInputRef: React.RefObject<HTMLInputElement | null>;
  newFolderName: string;
  setNewFolderName: (val: string) => void;
  submitNewFolder: () => Promise<void>;
  cancelNewFolder: () => void;
  newFolderAt: string | null;
  createFolderError: string | null;
}

export function NewFolderInput({
  folderInputRef,
  newFolderName,
  setNewFolderName,
  submitNewFolder,
  cancelNewFolder,
  newFolderAt,
  createFolderError,
}: NewFolderInputProps) {
  return (
    <div style={{ padding: "2px 0" }}>
      <input
        ref={folderInputRef}
        type="text"
        value={newFolderName}
        onChange={(e) => setNewFolderName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submitNewFolder();
          if (e.key === "Escape") cancelNewFolder();
        }}
        placeholder="new-folder"
        aria-label={`New folder name under ${newFolderAt || "the project root"}`}
        style={{ width: "90%", fontSize: "0.8rem", padding: "2px 6px" }}
      />
      {createFolderError && (
        <div role="status" style={{ fontSize: "0.72rem", color: "var(--warning-color)" }}>
          {createFolderError}
        </div>
      )}
    </div>
  );
}
