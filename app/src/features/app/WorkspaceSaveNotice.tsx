import { useSyncExternalStore } from "react";
import { retrySaves, saveFailures, subscribeSaveFailures } from "./workspaceSaveFailures";

/**
 * A file that could not be written is said, and stays said until it is written: the message names the file and the
 * reason (a full disk, a folder that cannot be written), and that the copy on disk is unchanged. It is not dismissible,
 * because the learner's work is at risk while it stands; Try again writes the unsaved files now.
 */
export function WorkspaceSaveNotice() {
  const failed = useSyncExternalStore(subscribeSaveFailures, saveFailures, saveFailures);
  if (failed.length === 0) return null;
  const shown = failed.slice(0, 3);
  return (
    <div className="records-save-notice" role="alert" data-qa="workspace-save-notice">
      <span>
        {shown.map((f) => (
          <span key={f.path} className="workspace-save-failure">
            {f.message}{" "}
          </span>
        ))}
        {failed.length > shown.length ? `${failed.length - shown.length} more files were not saved either. ` : ""}
        What you typed is still in the editor.
      </span>
      <button type="button" className="btn" onClick={retrySaves}>
        Try again
      </button>
    </div>
  );
}
