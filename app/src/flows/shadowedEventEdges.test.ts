import { describe, it, expect } from "vitest";
import { parse } from "../prismpath/prismpath.mjs";

// @ts-expect-error -- plain .mjs helper, typed only where consumed
import { serializeFlowGraph } from "../../scripts/lib/serialize_flow_graph.mjs";

// @ts-expect-error -- plain .mjs helper, typed only where consumed
import { shadowedEventEdges } from "../../scripts/lib/shadowedEventEdges.mjs";

// The event-tier shadow check the lesson validator (scripts/validate_flows.mjs) runs, proved end to
// end through the REAL vendored kernel — parse -> serialize -> check — so it cannot silently stop
// working or drift from PrismPath's reference (_check_event_shadowing in prismpath/analysis.py).
const check = (flow: string) => shadowedEventEdges(serializeFlowGraph(parse(flow)));

describe("shadowedEventEdges", () => {
  it("flags the second edge when one node awaits the same event twice", () => {
    const flow = [
      "---",
      "name: t",
      "start: a",
      "---",
      "",
      "## a",
      "work",
      "-> b: on event go",
      "-> c: on event go", // unreachable: the kernel routes the first `go` edge
      "",
      "## b",
      "done",
      "",
      "## c",
      "done",
      "",
    ].join("\n");
    const problems = check(flow);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toBe('[a] awaits "go" on more than one edge — the second is unreachable');
  });

  it("passes a node whose event edges all await distinct events", () => {
    const flow = [
      "---",
      "name: t",
      "start: a",
      "---",
      "",
      "## a",
      "work",
      "-> b: on event go",
      "-> c: on event stop",
      "",
      "## b",
      "done",
      "",
      "## c",
      "done",
      "",
    ].join("\n");
    expect(check(flow)).toEqual([]);
  });

  it("scopes shadowing per node — the same event on different nodes is fine", () => {
    const flow = [
      "---",
      "name: t",
      "start: a",
      "---",
      "",
      "## a",
      "work",
      "-> b: on event go",
      "",
      "## b",
      "more",
      "-> c: on event go", // same name, different node — reachable
      "",
      "## c",
      "done",
      "",
    ].join("\n");
    expect(check(flow)).toEqual([]);
  });
});
