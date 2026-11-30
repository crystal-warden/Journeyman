/**
 * Lines a tool writes about its own work rather than the learner's program: cargo's right-aligned status words
 * (`   Compiling guessing_game v0.1.0 (...)`, `    Finished ...`, `     Running ...`) and the app's own exit line.
 * The terminal draws them quieter and never hides them, since the Rust book teaches reading them.
 *
 * Cargo pads its verb to twelve columns, so the line starts with spaces; a program that prints "Running" at the
 * start of a line is left as it is.
 */
const CARGO_STATUS =
  /^ {1,11}(Compiling|Checking|Finished|Running|Downloading|Downloaded|Updating|Locking|Adding|Removing|Blocking|Fresh|Building|Documenting|Doc-tests|Packaging|Verifying|Installing|Installed|Replacing|Unpacking|Vendoring|Archiving|Packaged|Uploading|Waiting|Generated|Opening|Scraping)\s/;
const EXIT_LINE =
  /^\[(process exited with code -?\d+|stopped at the time limit|still running\.\.\. Ctrl\+C stops it)\]$/;

export function isToolStatusLine(line: string): boolean {
  return CARGO_STATUS.test(line) || EXIT_LINE.test(line);
}

/** What a batch run prints once it has gone quiet for a while, so a program stuck in a loop is not a blank screen. */
export const STILL_RUNNING_LINE = "[still running... Ctrl+C stops it]";
export const STILL_RUNNING_AFTER_MS = 3000;

/**
 * Calls `show` once if the run has not finished within `afterMs`. The returned function ends the wait and says
 * whether the notice was shown, so the caller can skip echoing the command a second time.
 */
export function noticeIfStillRunning(show: () => void, afterMs: number = STILL_RUNNING_AFTER_MS): () => boolean {
  let shown = false;
  const timer = setTimeout(() => {
    shown = true;
    show();
  }, afterMs);
  return () => {
    clearTimeout(timer);
    return shown;
  };
}
