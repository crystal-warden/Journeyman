import { describe, it, expect } from "vitest";
import { parse } from "../prismpath/prismpath.mjs";

// @ts-expect-error -- plain .mjs helper, typed only where consumed
import { serializeFlowGraph } from "../../scripts/lib/serialize_flow_graph.mjs";

// @ts-expect-error -- plain .mjs helper, typed only where consumed
import { floorCompletable } from "../../scripts/lib/floorCompletable.mjs";

// The floor-completability gate the lesson validator (scripts/validate_flows.mjs) runs, proved end
// to end through the REAL vendored kernel — parse -> serialize -> check. The mentor is enrichment,
// never the only way forward: a lesson whose required spine can only advance via `mentor_replied`
// would strand a floor-tier learner (no model), and this catches it at authoring time.

const MENTOR_ONLY = new Set(["mentor_replied"]);

function check(text: string): string[] {
  const graph = parse(text);
  return floorCompletable(serializeFlowGraph(graph), graph.start, MENTOR_ONLY);
}

describe("floorCompletable", () => {
  it("fails a lesson whose only exit from the start step is the mentor", () => {
    // The pp01 hazard: step 1 reaches the quiz ONLY via `on event mentor_replied`.
    const flow = `---
name: f
start: explore
---

## explore
Ask the guide.
-> quiz: on event mentor_replied

## quiz
Take the quiz.
-> complete: on event quiz_set_complete

## complete
Done.
`;
    const problems = check(flow);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("no floor-completable path");
  });

  it("passes when a deterministic event reaches the terminal", () => {
    // The pp01 fix: the spine advances on the quiz, mentor gone from the required path.
    const flow = `---
name: f
start: learn
---

## learn
Read, then take the quiz. (Optionally ask the guide.)
-> complete: on event quiz_set_complete

## complete
Done.
`;
    expect(check(flow)).toEqual([]);
  });

  it("passes when the mentor is one optional branch but a deterministic path also reaches the end", () => {
    const flow = `---
name: f
start: explore
---

## explore
Read or ask.
-> deepen: on event mentor_replied
-> complete: on event quiz_set_complete

## deepen
Extra, mentor-only.
-> complete: on event mentor_replied

## complete
Done.
`;
    expect(check(flow)).toEqual([]);
  });

  it("ignores optional detours that never reach a terminal", () => {
    // Detours loop back to the spine; they must not make a mentor-gated spine look completable.
    const flow = `---
name: f
start: read_it
---

## read_it
Read; optionally detour.
-> complete: on event quiz_set_complete
-> a_detour: on event a_detour

## a_detour
A side trip.
-> read_it: on event detour_done

## complete
Done.
`;
    expect(check(flow)).toEqual([]);
  });
});
