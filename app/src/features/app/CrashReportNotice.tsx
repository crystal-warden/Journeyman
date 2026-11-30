import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { CrashReportFile } from "./crashReports";

/**
 * The launch after a crash: one notice offers to add the crash report the app wrote (crash.rs) to Report a Problem,
 * where the learner reads it before sending anything. Either answer is final for that report, and neither deletes it:
 * "Not now" leaves it on disk, listed in Report a Problem. A status, not an alert: it waits for the learner and does
 * not take focus from what they opened the app to do.
 */
export function CrashReportNotice({ onAttach }: { onAttach: (report: CrashReportFile) => void }) {
  const [report, setReport] = useState<CrashReportFile | null>(null);
  useEffect(() => {
    let live = true;
    invoke<CrashReportFile | null>("crash_report_offer")
      .then((r) => live && setReport(r ?? null))
      .catch(() => undefined); // outside the desktop app there are no reports
    return () => {
      live = false;
    };
  }, []);
  if (!report) return null;
  const answer = (attach: boolean) => {
    // The notice is about to go with the button that has focus: focus moves to the toolbar's tab stop first, so it is
    // not lost, and Report a Problem returns it there when it closes.
    document.querySelector<HTMLElement>('[data-toolbar-item][tabindex="0"]')?.focus();
    setReport(null);
    invoke("crash_report_answered").catch(() => undefined);
    if (attach) onAttach(report);
  };
  return (
    <div className="update-notice crash-report-notice" role="status" data-qa="crash-report-notice">
      <span>
        Journeyman ran into a problem last time and wrote a crash report on this computer. Nothing was sent. Add it to
        Report a Problem, where you can read it before you send anything?
      </span>
      <span className="update-actions">
        <button type="button" className="btn btn-primary" onClick={() => answer(true)}>
          Add to Report a Problem
        </button>
        <button type="button" className="btn" onClick={() => answer(false)}>
          Not now
        </button>
      </span>
    </div>
  );
}
