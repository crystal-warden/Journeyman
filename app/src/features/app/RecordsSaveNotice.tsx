import { useState, useSyncExternalStore } from "react";
import { recordsError, subscribeRecordsError } from "../../records/store";

/**
 * Progress that could not be saved is said, not only logged: the reason, and that this session's work is still
 * held (the next save tries again). Dismissible; it comes back if a later save fails with a different reason.
 */
export function RecordsSaveNotice() {
  const error = useSyncExternalStore(subscribeRecordsError, recordsError, () => null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  if (!error || error === dismissed) return null;
  return (
    <div className="records-save-notice" role="alert" data-qa="records-save-notice">
      <span>
        Your progress could not be saved: {error}. Nothing from this session is lost yet; the next save tries again. If
        this keeps happening, use Help &gt; Report a Problem.
      </span>
      <button type="button" className="btn" onClick={() => setDismissed(error)}>
        Dismiss
      </button>
    </div>
  );
}
