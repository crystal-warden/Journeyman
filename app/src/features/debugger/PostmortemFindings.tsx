import { describeShape, ranges, usePostmortem } from "./postmortem";

/**
 * Under the error's explanation: an offer to run the failed run again with its values kept, then what that run
 * observed. Worded as one run's evidence (what the values were, which lines ran), never as the cause or the fix.
 */
export function PostmortemFindings({
  chapterId,
  onRun,
  onOpen,
}: {
  chapterId: string | null;
  onRun: (command: string) => void;
  onOpen: (file: string, line: number) => void;
}) {
  const { rerun, report, chapterId: forChapter } = usePostmortem();
  if (!rerun || forChapter !== chapterId) return null;
  if (!report) {
    return (
      <section
        className="map-findings map-postmortem"
        aria-label="Run it again, keeping the values"
        data-qa="postmortem-offer"
      >
        <button
          type="button"
          className="btn"
          data-qa="postmortem-run"
          onClick={() => onRun(rerun.command)}
          title={`Runs ${rerun.command} in the terminal`}
        >
          Run again, keeping the values
        </button>
        <span className="codemap-muted"> what each variable held where it failed, and which lines ran</span>
      </section>
    );
  }
  // The pack's own tests (gates/) are read, not written, by the learner: their unrun lines are not the learner's.
  const notRun = Object.entries(report.not_run ?? {}).filter(([file]) => !file.startsWith("gates/"));
  return (
    <section
      className="map-findings map-postmortem"
      aria-label="Observed when it ran again"
      data-qa="postmortem-report"
    >
      <div className="map-findings-title">Observed when it ran again</div>
      <p className="codemap-muted map-observed-note">
        One run of <code>{rerun.command}</code>: what happened then, not a rule about your code.
      </p>
      {report.failures.length === 0 && <p className="codemap-muted">That run did not fail.</p>}
      {report.failures.map((failure, i) => (
        <div key={i} className="postmortem-failure">
          <div>
            <code>{failure.error}</code>
            {failure.test && (
              <>
                {" "}
                in <code>{failure.test.split(".").pop()}</code>
              </>
            )}
          </div>
          <ol>
            {failure.frames.map((frame, j) => {
              const values = Object.entries(frame.values);
              return (
                <li key={j}>
                  <button type="button" className="local-link" onClick={() => onOpen(frame.file, frame.line)}>
                    {frame.file}:{frame.line}
                  </button>{" "}
                  <code>{frame.function}</code>
                  {values.length > 0 && (
                    <ul className="postmortem-values">
                      {values.map(([name, shape]) => (
                        <li key={name}>
                          <code>{name}</code>: {describeShape(shape)}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      ))}
      {notRun.length > 0 && (
        <div className="postmortem-not-run" data-qa="postmortem-not-run">
          <div className="map-since-check">Lines that never ran</div>
          <ul>
            {notRun.map(([file, lines]) => (
              <li key={file}>
                <code>{file}</code>:{" "}
                {ranges(lines).map((r, k) => (
                  <span key={r.start}>
                    {k > 0 && ", "}
                    <button type="button" className="local-link" onClick={() => onOpen(file, r.start)}>
                      {r.text}
                    </button>
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
