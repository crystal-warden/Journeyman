// @vitest-environment jsdom
import { createElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { useFailMarker, useFailMarkerFollowsPanel } from "./failMarker";
import type { LastRun } from "../now/lastRun";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mark = (line: number) => ({ file: "triage.py", line });
// The run printed the later step's failure first; the step the learner is on failed too, at another line.
const run: LastRun = {
  seq: 1,
  chapterId: "c1",
  command: "python -m unittest",
  success: false,
  advanced: [],
  streak: 1,
  blame: mark(40),
  failure: {
    failedTests: ["test_late", "test_now"],
    excerpt: ["late"],
    errorLine: "late",
    counts: null,
    byTest: {
      test_late: { excerpt: ["late"], errorLine: "late", blame: mark(40) },
      test_now: { excerpt: ["now"], errorLine: "now", blame: mark(12) },
    },
  } as unknown as LastRun["failure"],
};

function Probe(p: { last: LastRun | null; tests: string[] }) {
  useFailMarkerFollowsPanel(p.last, "c1", p.tests);
  return null;
}

describe("the gutter mark", () => {
  it("follows the failure the Stuck? panel shows, the current step's test before a later one's", () => {
    const el = document.createElement("div");
    const root = createRoot(el);
    act(() => root.render(createElement(Probe, { last: run, tests: [] })));
    expect(useFailMarker.getState().marker).toEqual(mark(40));
    // The lesson moves to the step that waits on test_now: the mark moves to its line, as the panel does.
    act(() => root.render(createElement(Probe, { last: run, tests: ["test_now"] })));
    expect(useFailMarker.getState().marker).toEqual(mark(12));
    // The learner edits that file: the mark goes and stays gone until the next run or step.
    act(() => useFailMarker.getState().edited("triage.py"));
    act(() => root.render(createElement(Probe, { last: run, tests: ["test_now"] })));
    expect(useFailMarker.getState().marker).toBeNull();
    // A page that is not the run's has no mark.
    act(() => root.render(createElement(Probe, { last: { ...run, seq: 2, chapterId: "other" }, tests: ["test_now"] })));
    expect(useFailMarker.getState().marker).toBeNull();
    act(() => root.unmount());
  });
});
