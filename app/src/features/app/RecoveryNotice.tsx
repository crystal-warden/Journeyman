import { useSyncExternalStore } from "react";
import { dismissRecoveryNotices, recoveryNotices, subscribeRecoveryNotices } from "./recoveryNotices";

/**
 * Said once, in plain words, when a file of the learner's was damaged and the app set it aside or restored it: which part,
 * what was done, and what that costs. The damaged file is kept on disk; nothing is deleted.
 */
export function RecoveryNotice() {
  const notices = useSyncExternalStore(subscribeRecoveryNotices, recoveryNotices, recoveryNotices);
  if (notices.length === 0) return null;
  return (
    <div className="records-save-notice" role="alert" data-qa="recovery-notice">
      <span>
        {notices.map((n, i) => (
          <span key={i} className="recovery-notice-item">
            {n.message}{" "}
          </span>
        ))}
        If this happens again, use Help &gt; Report a Problem.
      </span>
      <button type="button" className="btn" onClick={dismissRecoveryNotices}>
        Dismiss
      </button>
    </div>
  );
}
