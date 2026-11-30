import { describe, expect, it } from "vitest";
import { parse, eventTarget } from "../prismpath/prismpath.mjs";
import type { FlowGraph } from "../prismpath/prismpath.mjs";
import {
  DEBUG_BREAKPOINT_HIT,
  DEBUG_STOPPED,
  OBSERVABLE_EVENTS,
  debugStopEvents,
  deliverFirst,
} from "./observedEvents";
import appSrc from "../App.tsx?raw";
import useAppDebuggerSrc from "../features/app/useAppDebugger.ts?raw";
import usePythonDebuggerSrc from "../features/debugger/usePythonDebugger.ts?raw";

/**
 * Debugger stops as lesson events: Act II teaches the debugger, so a step may wait on "a breakpoint was hit in
 * `totals.py`". The routing runs through the real kernel, as observedEvents.test.ts does.
 */

const lesson = `---
name: debug_lesson
start: set_breakpoint
---

## set_breakpoint

Put a breakpoint on the line that adds to the total, and press Debug.

-> step_once: on event debug_breakpoint_hit@totals.py

## step_once

Step over one line and watch \`total\` change.

-> at_line: on event debug_stopped@totals.py

## at_line

Step until the debugger is on line 12.

-> done: on event debug_stopped@totals.py:12

## done

Finished.
`;

function emitter(graph: FlowGraph, start: string) {
  let at = start;
  const emitted: string[] = [];
  return {
    emit: async (event: string) => {
      emitted.push(event);
      const next = eventTarget(graph, at, event);
      if (!next) return null;
      at = next;
      return next;
    },
    at: () => at,
    emitted,
  };
}

describe("the events one debugger stop supports", () => {
  it("names a breakpoint hit and the stop, by file basename and by line, most specific first", () => {
    expect(debugStopEvents({ reason: "breakpoint", file: "qdesk/totals.py", line: 12 })).toEqual([
      "debug_breakpoint_hit@totals.py:12",
      "debug_breakpoint_hit@totals.py",
      "debug_breakpoint_hit",
      "debug_stopped@totals.py:12",
      "debug_stopped@totals.py",
      "debug_stopped",
    ]);
  });

  it("names a step as a stop, never as a breakpoint hit", () => {
    expect(debugStopEvents({ reason: "step", file: "totals.py", line: 3 })).toEqual([
      "debug_stopped@totals.py:3",
      "debug_stopped@totals.py",
      "debug_stopped",
    ]);
  });

  it("reads lldb-dap's absolute paths and breakpoint kinds the same way", () => {
    expect(
      debugStopEvents({ reason: "function breakpoint", file: "/Users/learner/ws/receive/src/main.rs", line: 4 })[1],
    ).toBe("debug_breakpoint_hit@main.rs");
    expect(debugStopEvents({ reason: "breakpoint", file: "C:\\ws\\totals.py", line: 2 })[1]).toBe(
      "debug_breakpoint_hit@totals.py",
    );
  });

  it("emits nothing for a pause that is neither a breakpoint nor a step", () => {
    for (const reason of ["exception", "entry", "pause", "", undefined]) {
      expect(debugStopEvents({ reason, file: "totals.py", line: 1 })).toEqual([]);
    }
  });

  it("keeps the bare event when the stop names no file", () => {
    expect(debugStopEvents({ reason: "step", file: null, line: null })).toEqual(["debug_stopped"]);
  });

  it("is in the vocabulary, so a lesson that waits on a stop validates", () => {
    expect(OBSERVABLE_EVENTS).toContain(DEBUG_STOPPED);
    expect(OBSERVABLE_EVENTS).toContain(DEBUG_BREAKPOINT_HIT);
  });
});

describe("delivering a debugger stop to a lesson", () => {
  const graph = parse(lesson) as FlowGraph;

  it("moves one step per stop, however many forms the stop has", async () => {
    const flow = emitter(graph, graph.start);
    // A breakpoint hit on line 12 matches every step of this lesson; it moves only the first.
    expect(await deliverFirst(flow.emit, debugStopEvents({ reason: "breakpoint", file: "totals.py", line: 12 }))).toBe(
      "step_once",
    );
    expect(flow.at()).toBe("step_once");
    expect(await deliverFirst(flow.emit, debugStopEvents({ reason: "step", file: "totals.py", line: 11 }))).toBe(
      "at_line",
    );
    expect(await deliverFirst(flow.emit, debugStopEvents({ reason: "step", file: "totals.py", line: 12 }))).toBe(
      "done",
    );
  });

  it("a step does not stand in for a breakpoint, and another file does not count", async () => {
    const flow = emitter(graph, graph.start);
    // With no breakpoint set the Python debugger stops on the first line as a step.
    expect(await deliverFirst(flow.emit, debugStopEvents({ reason: "step", file: "totals.py", line: 1 }))).toBeNull();
    expect(
      await deliverFirst(flow.emit, debugStopEvents({ reason: "breakpoint", file: "report.py", line: 4 })),
    ).toBeNull();
    expect(flow.at()).toBe("set_breakpoint");
  });

  it("both debuggers hand their stops to the flow", () => {
    // Source pins on the thin wiring the kernel cannot see.
    expect(usePythonDebuggerSrc).toMatch(
      /stoppedRef\.current\?\.\(\{ reason: event\.reason, file: event\.file, line: event\.line \}\)/,
    );
    expect(useAppDebuggerSrc).toMatch(/stoppedRef\.current\?\.\(\{ reason: payload\.reason, file, line \}\)/);
    expect(appSrc).toMatch(/deliverFirst\(guidedFlow\.emit, debugStopEvents\(stop\)\)/);
  });
});
