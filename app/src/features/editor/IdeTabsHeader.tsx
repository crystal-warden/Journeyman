import React from "react";
import { fileIcon } from "./editorDecorations";
import { onTabListKey } from "../../a11y/tabs";
import { EDITOR_TABPANEL_ID, editorTabId } from "./editorTabs";

interface IdeTabButtonProps {
  file: string;
  index: number;
  active: boolean;
  canClose: boolean;
  saveState: "clean" | "dirty" | "saved";
  onSelectFile: (file: string) => void;
  onCloseFile: (file: string) => void;
}

/** The keys a tab answers (the WAI-ARIA tabs pattern, deletable tabs): arrows and Home/End move, Delete closes. */
function onTabKey(
  e: React.KeyboardEvent<HTMLButtonElement>,
  index: number,
  files: string[],
  onSelectFile: (f: string) => void,
  onCloseFile: (f: string) => void,
  canClose: boolean,
) {
  if (e.key === "Delete" && canClose) {
    e.preventDefault();
    onCloseFile(files[index]);
    return;
  }
  onTabListKey(
    e,
    files.map((_, i) => editorTabId(i)),
    index,
    (k) => onSelectFile(files[k]),
  );
}

function IdeTabButton({
  file,
  index,
  files,
  active,
  canClose,
  saveState,
  onSelectFile,
  onCloseFile,
}: IdeTabButtonProps & { files: string[] }) {
  return (
    // Only the tab is in the tab list's tree: the row around it is presentation, and the saved mark and the close
    // button beside it are hidden from assistive technology (the save is announced outside the list, and Delete on
    // the tab closes it).
    <div className={`ide-tab${active ? " active" : ""}`} role="presentation">
      <button
        type="button"
        className="ide-tab-select"
        data-qa={`tab-${file}`}
        role="tab"
        id={editorTabId(index)}
        aria-selected={active}
        aria-controls={EDITOR_TABPANEL_ID}
        tabIndex={active ? 0 : -1}
        title={canClose ? `${file} (Delete closes it)` : file}
        onClick={() => onSelectFile(file)}
        onKeyDown={(e) => onTabKey(e, index, files, onSelectFile, onCloseFile, canClose)}
        // Middle-click closes, the editor convention.
        onAuxClick={(e) => {
          if (e.button === 1) onCloseFile(file);
        }}
      >
        <span aria-hidden="true">{fileIcon(file)} </span>
        {file.split("/").pop()}
        {active && saveState === "dirty" && (
          <span className="ide-tab-dirty" title="Unsaved changes — ⌘S/Ctrl-S to save">
            <span aria-hidden="true">●</span>
            <span className="sr-only">, unsaved changes</span>
          </span>
        )}
      </button>
      {active && saveState === "saved" && (
        <span className="ide-tab-saved" aria-hidden="true">
          ✓ Saved
        </span>
      )}
      {canClose && (
        // A mouse target; from the keyboard, Delete on the tab closes it (one tab stop per file).
        <button
          type="button"
          className="ide-tab-close"
          tabIndex={-1}
          aria-hidden="true"
          aria-label={`Close ${file}`}
          title={`Close ${file}`}
          onClick={() => onCloseFile(file)}
        >
          ×
        </button>
      )}
    </div>
  );
}

interface IdeTabsHeaderProps {
  openFiles: string[];
  activeFile: string;
  onSelectFile: (file: string) => void;
  onCloseFile: (file: string) => void;
  saveState: "clean" | "dirty" | "saved";
}

export function IdeTabsHeader({ openFiles, activeFile, onSelectFile, onCloseFile, saveState }: IdeTabsHeaderProps) {
  return (
    <div className="ide-tabs">
      <div className="ide-tablist" role="tablist" aria-label="Open files">
        {openFiles.map((file, index) => (
          <IdeTabButton
            key={file}
            file={file}
            index={index}
            files={openFiles}
            active={file === activeFile}
            canClose={openFiles.length > 1}
            saveState={saveState}
            onSelectFile={onSelectFile}
            onCloseFile={onCloseFile}
          />
        ))}
      </div>
      {/* The save is said here, outside the tab list, which holds tabs only; the "✓ Saved" beside the tab is for the eye. */}
      <span className="sr-only" role="status">
        {saveState === "saved" && openFiles.includes(activeFile) ? `${activeFile.split("/").pop()} saved` : ""}
      </span>
      {openFiles.length > 2 && (
        // A walk through an act leaves dozens of tabs open. This closes all but the
        // one being edited, through the same path as each tab's own close.
        <button
          type="button"
          className="ide-tab-close-others"
          data-qa="close-other-tabs"
          title="Close every tab except this one"
          aria-label="Close every tab except the active one"
          onClick={() => {
            for (const file of openFiles) {
              if (file !== activeFile) onCloseFile(file);
            }
          }}
        >
          Close others
        </button>
      )}
    </div>
  );
}
