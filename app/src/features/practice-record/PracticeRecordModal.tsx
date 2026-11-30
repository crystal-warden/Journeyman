import { PracticeRecordPanel } from "./PracticeRecordPanel";
import { useDialogFocus } from "../app/useDialogFocus";

/**
 * File > Practice Record…: the record of practice, its export, countersigning and checks, in a dialog. It was a tab
 * beside the Book, but a learner opens it rarely and never while working a lesson, so it lives in
 * the menu bar and the command palette, and the reading column keeps the Book, the Browser and the Code map.
 */
export function PracticeRecordModal({ onClose, hasLessons = true }: { onClose: () => void; hasLessons?: boolean }) {
  const ref = useDialogFocus(onClose);
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="practice-record-title">
      <div className="modal-content settings-content practice-record-content" ref={ref}>
        <div className="modal-header">
          <h2 id="practice-record-title" className="settings-title">
            Practice Record
          </h2>
          <button type="button" className="btn btn-icon-only" onClick={onClose} aria-label="Close Practice Record">
            ✕
          </button>
        </div>
        <div className="modal-body settings-body">
          <PracticeRecordPanel hasLessons={hasLessons} />
        </div>
      </div>
    </div>
  );
}
