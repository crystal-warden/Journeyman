import React from "react";

const OPEN_KEY = "journeyman.filesDrawerOpen";

function readOpen(): boolean {
  try {
    return window.localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * The workspace's files, beside the editor: a narrow "Files" tab on the editor's left edge opens a small panel with
 * the file tree and closes it again. The tree could only cover the reading or the help column (View menu), which
 * took a whole column away to open one file. The open state is remembered per viewer;
 * Escape inside the panel closes it and returns focus to the tab. While the tree already covers a column, the tab
 * is not shown.
 */
export function FilesDrawer(props: { tree: React.ReactNode; covered: boolean; children: React.ReactNode }) {
  const { tree, covered, children } = props;
  const [open, setOpen] = React.useState(readOpen);
  const toggleRef = React.useRef<HTMLButtonElement>(null);

  const set = (next: boolean) => {
    setOpen(next);
    try {
      window.localStorage.setItem(OPEN_KEY, next ? "1" : "0");
    } catch {
      /* a convenience only */
    }
  };

  return (
    // One shape whether or not the tab shows, so toggling the View menu's explorer never remounts the editor.
    <div className="files-drawer-host">
      {!covered && (
        <button
          ref={toggleRef}
          type="button"
          className={`files-drawer-tab${open ? " open" : ""}`}
          aria-expanded={open}
          aria-controls="files-drawer"
          data-qa="files-drawer-toggle"
          title={open ? "Hide the workspace files" : "Show the workspace files"}
          onClick={() => set(!open)}
        >
          <span aria-hidden="true">📁</span>
          <span className="files-drawer-tab-label">Files</span>
        </button>
      )}
      {open && !covered && (
        <aside
          id="files-drawer"
          className="files-drawer"
          aria-label="Workspace files"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              set(false);
              toggleRef.current?.focus();
            }
          }}
        >
          {tree}
        </aside>
      )}
      <div className="files-drawer-main">{children}</div>
    </div>
  );
}
