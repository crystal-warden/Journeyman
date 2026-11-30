import { describe, expect, it } from "vitest";
import { parse, eventTarget } from "../prismpath/prismpath.mjs";
import type { FlowGraph } from "../prismpath/prismpath.mjs";
import { ALL_OF, deliverOutcome, resolveAllOf } from "./observedEvents";
import type { ToolchainManifest } from "./toolchain";

/** A Python lesson whose steps each wait on all of their own tests: a run passing only some of them moves nothing. */
const spec: ToolchainManifest = {
  kind: "python",
  commands: [
    {
      name: "test",
      argv: ["-m", "unittest", "-v"],
      success_pattern: "^OK",
      results_stream: "both",
      stdout_artifacts: "^(test_\\w+) \\([\\w.]+\\) \\.\\.\\. ok$",
      events: { rerun: "python_test_rerun", passed: "python_test_passed", failed: "python_test_failed" },
    },
  ],
} as unknown as ToolchainManifest;

const lesson = `---
name: two-gates
start: write
---

## write

Write it.

-> trace: on event python_test_passed@test_gate_a+test_gate_b

## trace

Trace it.

-> complete: on event python_test_passed@test_gate_a+test_gate_b+test_gate_c

## complete

Done.
`;

const graph = parse(lesson) as FlowGraph;

function at(start: string) {
  let position = start;
  return {
    emit: async (event: string) => {
      // What the step awaits, read from the parsed edges ("on event <name>"), as the app reads it from its graph.
      const awaiting = (graph.nodes[position]?.edges ?? []).map(([, cond]) => String(cond).replace(/^on event /, ""));
      const resolved = event.includes(`@${ALL_OF}`) ? resolveAllOf(event, awaiting) : event;
      if (!resolved) return null;
      const next = eventTarget(graph, position, resolved);
      if (!next) return null;
      position = next;
      return next;
    },
    where: () => position,
  };
}

const run = (passed: string[], failed: string[] = []) => ({
  args: [],
  stdout: "",
  stderr: [
    ...passed.map((t) => `${t} (gates.x.Gate.${t}) ... ok`),
    ...failed.map((t) => `${t} (gates.x.Gate.${t}) ... FAIL`),
    failed.length ? "FAILED (failures=1)" : "OK",
  ].join("\n"),
});

describe("a step bound to all of its own tests", () => {
  it("resolves an all-of event only when every named test passed", () => {
    const awaiting = ["python_test_passed@test_gate_a+test_gate_b"];
    expect(resolveAllOf(`python_test_passed@${ALL_OF}test_gate_a,test_gate_b,test_other`, awaiting)).toBe(awaiting[0]);
    expect(resolveAllOf(`python_test_passed@${ALL_OF}test_gate_a`, awaiting)).toBeNull();
  });

  it("does not move on a run that passed only some of the step's tests, even a run that ended OK", async () => {
    const flow = at("write");
    await deliverOutcome(flow.emit, spec, "test", true, run(["test_gate_a"]));
    expect(flow.where()).toBe("write");
  });

  it("moves one step per requirement met, and two in a row when one run meets both", async () => {
    const flow = at("write");
    await deliverOutcome(flow.emit, spec, "test", false, run(["test_gate_a", "test_gate_b"], ["test_gate_c"]));
    expect(flow.where()).toBe("trace");
    const again = at("write");
    await deliverOutcome(again.emit, spec, "test", true, run(["test_gate_a", "test_gate_b", "test_gate_c"]));
    expect(again.where()).toBe("complete");
  });
});
