import { afterEach, describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { blamedLine, summarizeFailure } from "./failure";
import { failureView, sameFailure, useLastRun } from "../now/lastRun";
import { failMarkerText, useFailMarker } from "../editor/failMarker";
import { BlamedLine, DebugNudge } from "./StuckPanel";

const FAILED = String.raw`^(test_\w+) \([\w.]+\) \.\.\. (?:FAIL|ERROR)$`;
const WS = "/Users/learner/Library/Application Support/journeyman/workspaces/python";
const files = ["qdesk/totals.py", "gates/test_week.py", "tests/test_mine.py"];
const gates = new Set(["gates/test_week.py"]);

const log = [
  "test_week (gates.test_week.Week.test_week) ... ERROR",
  "",
  "======================================================================",
  "ERROR: test_week (gates.test_week.Week.test_week)",
  "----------------------------------------------------------------------",
  "Traceback (most recent call last):",
  `  File "${WS}/gates/test_week.py", line 14, in test_week`,
  "    self.assertEqual(total(week), 7)",
  `  File "${WS}/qdesk/totals.py", line 12, in total`,
  "    return sum(n.units for n in nights)",
  `  File "/opt/toolchains/python/lib/python3.14/functools.py", line 40, in wrapper`,
  "TypeError: unsupported operand type(s) for +: 'int' and 'str'",
  "",
  "----------------------------------------------------------------------",
  "FAILED (errors=1)",
].join("\n");

describe("the line a failure blames", () => {
  it("is the last frame in the learner's own file, never a gate file or the standard library", () => {
    expect(blamedLine(log, FAILED, files, gates)).toEqual({ file: "qdesk/totals.py", line: 12 });
  });

  it("is none when the failure names no line of the learner's", () => {
    const onlyGate = log.replace(/^.*qdesk\/totals\.py.*\n.*\n/m, "");
    expect(blamedLine(onlyGate, FAILED, files, gates)).toBeNull();
  });

  it("reads a Rust panic's place too", () => {
    const panic = "thread 'main' panicked at src/main.rs:7:5:\nindex out of bounds\nerror: test failed";
    expect(blamedLine(panic, undefined, ["src/main.rs"], new Set())).toEqual({ file: "src/main.rs", line: 7 });
  });

  it("has words for its gutter mark", () => {
    expect(failMarkerText({ file: "qdesk/totals.py", line: 12 })).toBe(
      "The last run failed here: line 12 of qdesk/totals.py",
    );
  });

  it("goes when the learner edits that file, and only that file", () => {
    const m = useFailMarker.getState();
    m.show({ file: "qdesk/totals.py", line: 12 });
    m.edited("qdesk/other.py");
    expect(useFailMarker.getState().marker).not.toBeNull();
    useFailMarker.getState().edited("qdesk/totals.py");
    expect(useFailMarker.getState().marker).toBeNull();
  });
});

describe("the same failure, again and again", () => {
  afterEach(() => useLastRun.setState({ last: null }));
  const failure = summarizeFailure(log, FAILED);
  const blame = { file: "qdesk/totals.py", line: 12 };
  const run = { chapterId: "tut-04", command: "python -m unittest", success: false, advanced: [], failure, blame };

  it("is the same failing test, or the same error at the same line", () => {
    expect(sameFailure(failure, blame)).toBe("test:test_week");
    expect(sameFailure({ failedTests: [], errorLine: "NameError: x", excerpt: [] }, blame)).toBe(
      "error:NameError: x@qdesk/totals.py:12",
    );
    expect(sameFailure(null, blame)).toBeNull();
  });

  it("counts runs in a row on one page, and a pass or a different failure starts again", () => {
    const rec = useLastRun.getState().record;
    rec(run);
    rec(run);
    expect(useLastRun.getState().last?.streak).toBe(2);
    rec({ ...run, chapterId: "tut-05" });
    expect(useLastRun.getState().last?.streak).toBe(1);
    rec({ ...run, chapterId: "tut-05", success: true, failure: null, blame: null });
    expect(useLastRun.getState().last?.streak).toBe(0);
  });

  it("after the third, the Stuck? panel suggests a breakpoint on the marked line, calmly", () => {
    const rec = useLastRun.getState().record;
    rec(run);
    rec(run);
    expect(failureView(useLastRun.getState().last, "tut-04", true).nudge).toBe(false);
    rec(run);
    const view = failureView(useLastRun.getState().last, "tut-04", true);
    expect(view.nudge).toBe(true);
    expect(view.blame).toEqual(blame);
    // No debugger in this build, or another page: no suggestion.
    expect(failureView(useLastRun.getState().last, "tut-04", false).nudge).toBe(false);
    expect(failureView(useLastRun.getState().last, "tut-05", true).failure).toBeNull();
    const html = renderToString(
      <>
        <BlamedLine blame={blame} onOpenLine={() => {}} />
        <DebugNudge blame={blame} />
      </>,
    ).replace(/<!-- -->/g, "");
    expect(html).toContain("It points at line 12 of <code>qdesk/totals.py</code>, marked in the editor.");
    expect(html).toMatch(
      /<p class="stuck-note" data-qa="stuck-debug-nudge">This has failed the same way three times\. A breakpoint on line 12 of <code>qdesk\/totals\.py<\/code>/,
    );
  });
});
