import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getVersion } from "@tauri-apps/api/app";
import { reportDetails, type ReportContext } from "./reportDetails";
import { useDialogFocus } from "./useDialogFocus";
import { supportContact } from "../../support";
import { reportTime, type CrashReportFile } from "./crashReports";

/**
 * Help > Report a Problem. Journeyman sends nothing by itself (no telemetry): this says what a useful report holds,
 * gives the details the learner would otherwise have to look up, and opens the log folder so they can attach the
 * log. The learner sends it, by email, when they choose.
 *
 * It also lists the crash reports on this computer (crash.rs), each to read, add to the report or delete. One is
 * added already when the learner said yes to the offer after a crash (CrashReportNotice); an added report is shown in
 * full and copied with the details, and the learner attaches its file from the crash report folder themselves.
 */
export function ReportProblemModal({
  context,
  onClose,
  crashReport = null,
}: {
  context: ReportContext;
  onClose: () => void;
  crashReport?: CrashReportFile | null;
}) {
  const ref = useDialogFocus(onClose);
  const [note, setNote] = useState<string | null>(null);
  const [version, setVersion] = useState<string | undefined>(undefined);
  const [firstRun, setFirstRun] = useState<unknown>(undefined);
  const [reports, setReports] = useState<CrashReportFile[]>(crashReport ? [crashReport] : []);
  const [added, setAdded] = useState<string | null>(crashReport?.name ?? null);
  // A deleted report takes its buttons with it: focus goes to the list's heading rather than being lost.
  const crashesHeading = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => undefined);
    // Outside the desktop app, or before the record exists, the report simply lacks the device profile.
    invoke<unknown>("first_run_record")
      .then((r) => setFirstRun(r ?? undefined))
      .catch(() => undefined);
    invoke<CrashReportFile[]>("crash_reports_list")
      .then((list) => setReports(list ?? []))
      .catch(() => undefined);
  }, []);
  const addedReport = reports.find((r) => r.name === added) ?? null;
  const details = reportDetails({ ...context, version, firstRun });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(addedReport ? `${details}\n\n${addedReport.text}` : details);
      setNote(addedReport ? "Copied, with the crash report." : "Copied.");
    } catch {
      setNote("Could not copy: select the details and copy them by hand.");
    }
  };
  const showFolder = async (command: string, what: string) => {
    try {
      const dir = await invoke<string>(command);
      setNote(`The ${what} is open: ${dir}`);
    } catch (e) {
      setNote(`Could not open the ${what}: ${String(e)}`);
    }
  };
  const remove = async (name: string | null) => {
    try {
      await invoke("crash_reports_delete", { name });
      setReports((list) => (name ? list.filter((r) => r.name !== name) : []));
      if (name === null || name === added) setAdded(null);
      setNote(name ? "The crash report is deleted." : "Every crash report is deleted.");
      crashesHeading.current?.focus();
    } catch (e) {
      setNote(`Could not delete: ${String(e)}`);
    }
  };
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="report-title">
      <div className="modal-content settings-content" ref={ref}>
        <div className="modal-header">
          <h2 id="report-title" className="settings-title">
            Report a Problem
          </h2>
          <button type="button" className="btn btn-icon-only" onClick={onClose} aria-label="Close Report a Problem">
            ✕
          </button>
        </div>
        <div className="modal-body settings-body">
          {/* Literally true, and kept so (FTC Act s.5): there is no check
              at start, no telemetry and no crash upload; each of these happens only on the learner's click, and not at
              all while Work offline is on (offline.rs). A crash report is written on this computer and never sent. */}
          <p>
            Journeyman sends nothing on its own. It goes online only when you ask it to: to download the mentor&apos;s
            model or a pack&apos;s tools, or to check for a pack update. With Network connection unchecked, in Settings,
            it does none of these. To report a problem, email {supportContact()} with:
          </p>
          <ol className="report-steps">
            <li>What you did, what you expected, and what happened instead.</li>
            <li>The details below (they say which version, computer and page).</li>
            <li>
              The log file from the log folder, <code>journeyman.log</code>. It holds the app&apos;s own messages, never
              your code.
            </li>
            {addedReport && (
              <li>
                The crash report shown below, the file <code>{addedReport.name}</code> in the crash report folder. Read
                it first: it holds the time, the version, your computer&apos;s system and the error, never your code.
              </li>
            )}
          </ol>
          <pre className="report-details" data-qa="report-details">
            {details}
          </pre>
          {addedReport && (
            <pre
              className="report-details"
              data-qa="report-crash"
              aria-label={`Crash report from ${reportTime(addedReport.name)}`}
              tabIndex={0}
            >
              {addedReport.text}
            </pre>
          )}
          <div className="report-actions">
            <button type="button" className="btn" onClick={() => void copy()}>
              Copy the details
            </button>
            <button type="button" className="btn" onClick={() => void showFolder("reveal_log_folder", "log folder")}>
              Show the log folder
            </button>
          </div>
          <section aria-labelledby="report-crashes-heading" data-qa="report-crashes">
            <h3 id="report-crashes-heading" ref={crashesHeading} tabIndex={-1}>
              Crash reports on this computer
            </h3>
            {reports.length === 0 ? (
              <p className="settings-hint">
                There are none. If Journeyman crashes, or meets an error it cannot handle, it writes one here, and never
                sends it.
              </p>
            ) : (
              <>
                <p className="settings-hint">
                  Journeyman keeps the last five, each written when it crashed or met an error it could not handle. None
                  has been sent. Open one to read it.
                </p>
                <ul className="report-crash-list">
                  {reports.map((r) => (
                    <li key={r.name}>
                      <details>
                        <summary>
                          Crash report from {reportTime(r.name)}
                          {r.name === added ? " (added to this report)" : ""}
                        </summary>
                        <pre className="report-details">{r.text}</pre>
                      </details>
                      <span className="report-actions">
                        {r.name !== added && (
                          <button
                            type="button"
                            className="btn"
                            onClick={() => setAdded(r.name)}
                            aria-label={`Add the crash report from ${reportTime(r.name)} to this report`}
                          >
                            Add to this report
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn"
                          onClick={() => void remove(r.name)}
                          aria-label={`Delete the crash report from ${reportTime(r.name)}`}
                        >
                          Delete
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="report-actions">
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void showFolder("reveal_crash_reports", "crash report folder")}
                  >
                    Show the crash report folder
                  </button>
                  <button type="button" className="btn" onClick={() => void remove(null)}>
                    Delete all crash reports
                  </button>
                </div>
              </>
            )}
          </section>
          <p role="status" className="settings-hint">
            {note ?? ""}
          </p>
        </div>
      </div>
    </div>
  );
}
