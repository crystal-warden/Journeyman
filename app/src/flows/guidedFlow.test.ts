import { describe, it, expect } from "vitest";
import flowText from "./__fixtures__/guided_path.md?raw";
import expectedGraph from "./__fixtures__/guided_path.expected.json";
import { getFlowKernel, resetFlowKernelForTests, type FlowKernel, type KernelGraph } from "./kernelClient";
// The shared serializer the pack tooling writes goldens with — the same shape the kernel
// adapters build, asserted from both sides.

// @ts-expect-error -- plain .mjs module, typed only where consumed
import { serializeFlowGraph } from "../../scripts/lib/serialize_flow_graph.mjs";
import { parse } from "../prismpath/prismpath.mjs";
import type { FlowGraph } from "../prismpath/prismpath.mjs";
import {
  stepsFor,
  awaitingEvents,
  expectedEvent,
  isTerminal,
  displayOrder,
  mainPath,
  splitInstruction,
  stepGateTests,
} from "./guidedFlow";

/**
 * Under vitest there is no Tauri shell, so `getFlowKernel` resolves to the `.mjs` backend — the
 * same certified kernel, which is exactly why testing this path says something about the app:
 * the two backends share one spec and one serialized shape, and the fixture test below is one of
 * the two votes (cargo casts the other) keeping the shapes identical.
 */
async function kernelOrThrow(): Promise<FlowKernel> {
  resetFlowKernelForTests();
  const kernel = await getFlowKernel();
  expect(kernel, "vitest runs carry the vendored kernel").not.toBeNull();
  expect(kernel!.backend).toBe("mjs"); // no shell here; selection must land on the fallback
  return kernel!;
}

async function loadGraph(): Promise<KernelGraph> {
  return (await kernelOrThrow()).loadGraph(flowText);
}

describe("the two kernel backends share one serialized shape", () => {
  it(".mjs serialization matches the fixture the native serializer also asserts", () => {
    // guided_path.expected.json is the meeting point: cargo test asserts the prismpath-rs
    // serialization equals it; this asserts the .mjs adapter does too. If either implementation
    // (or the lesson) changes shape, exactly one gate goes red and the drift is visible.
    const got = serializeFlowGraph(parse(flowText) as FlowGraph);
    expect(got).toEqual(expectedGraph);
  });

  it("classifies edges in the kernel, not in display code", async () => {
    const graph = await loadGraph();
    const edge = graph.nodes["inspect_main"].edges[0];
    // The kernel's own classification travels with the edge — the UI never regexes a condition.
    expect(edge.isEvent).toBe(true);
    expect(edge.eventName).toBe("main_rs_opened");
    expect(edge.isDeterministic).toBe(false);
  });
});

describe("guided flow logic", () => {
  it("derives the checklist from the lesson document, not from hardcoded steps", async () => {
    const graph = await loadGraph();
    // Order comes from walking the graph, so recovery branches follow the step that reaches them.
    expect(displayOrder(graph)).toEqual(["inspect_main", "compiler_check", "ask_mentor", "read_error", "complete"]);
  });

  it("lists the ending step last, even when an early step can jump to it", () => {
    const edge = (target: string) => ({
      target,
      condition: "",
      isEvent: true,
      eventName: "e",
      isError: false,
      isDeterministic: false,
    });
    const graph = {
      name: "x",
      start: "brief",
      nodes: {
        brief: { instruction: "", edges: [edge("write"), edge("complete")] },
        write: { instruction: "", edges: [edge("complete"), edge("read_error")] },
        read_error: { instruction: "", edges: [edge("write"), edge("complete")] },
        complete: { instruction: "", edges: [] },
      },
    } as unknown as Parameters<typeof displayOrder>[0];
    expect(displayOrder(graph)).toEqual(["brief", "write", "read_error", "complete"]);
    // The main path follows each step's first edge: the detour is shown only once the learner takes it.
    expect(mainPath(graph)).toEqual(["brief", "write", "complete"]);
  });

  it("reads step titles and prose out of the Markdown", async () => {
    const graph = await loadGraph();
    // This breaks if someone edits the lesson prose — which is the point: the curriculum is the
    // source of truth, and the UI renders whatever it says.
    const steps = stepsFor(graph, "inspect_main", ["inspect_main"]);
    const first = steps[0];
    expect(first.title).toBe("Step 1 — Inspect the main function.");
    expect(first.body).toContain("fn main()");
    expect(first.current).toBe(true);
    expect(first.visited).toBe(true);
  });

  it("falls back to a humanised id when a step has no bold title", () => {
    expect(splitInstruction("just prose", "read_error")).toEqual({
      title: "Read Error",
      body: "just prose",
    });
  });

  it("exposes the events that advance each step", async () => {
    const graph = await loadGraph();
    expect(awaitingEvents(graph, "inspect_main")).toEqual(["main_rs_opened"]);
    expect(awaitingEvents(graph, "compiler_check").sort()).toEqual(["cargo_check_failed", "cargo_check_passed"]);
    expect(awaitingEvents(graph, "complete")).toEqual([]);
  });

  it("advances on a matching event", async () => {
    const kernel = await kernelOrThrow();
    await expect(kernel.advance("inspect_main", "main_rs_opened", flowText)).resolves.toBe("compiler_check");
  });

  it("ignores an event that does not apply to the current step", async () => {
    // A stray mentor reply while the learner is still on step 1 must not skip ahead.
    const kernel = await kernelOrThrow();
    await expect(kernel.advance("inspect_main", "mentor_replied", flowText)).resolves.toBeNull();
  });

  it("routes a failed compile into the error step and back", async () => {
    const kernel = await kernelOrThrow();
    await expect(kernel.advance("compiler_check", "cargo_check_failed", flowText)).resolves.toBe("read_error");
    await expect(kernel.advance("read_error", "cargo_check_rerun", flowText)).resolves.toBe("compiler_check");
  });

  it("marks only the terminal step as complete", async () => {
    const graph = await loadGraph();
    expect(isTerminal(graph, "complete")).toBe(true);
    expect(isTerminal(graph, "compiler_check")).toBe(false);
  });

  it("tracks visited steps distinctly from the current one", async () => {
    const graph = await loadGraph();
    const steps = stepsFor(graph, "compiler_check", ["inspect_main", "compiler_check"]);
    const byId = Object.fromEntries(steps.map((s) => [s.id, s]));
    expect(byId.inspect_main.visited).toBe(true);
    expect(byId.inspect_main.current).toBe(false);
    expect(byId.compiler_check.current).toBe(true);
    expect(byId.complete.visited).toBe(false);
  });

  it("identifies future steps as unvisited and not current so they can be locked", async () => {
    const graph = await loadGraph();
    const steps = stepsFor(graph, "inspect_main", ["inspect_main"]);
    const futureSteps = steps.filter((s) => !s.visited && !s.current);
    expect(futureSteps.length).toBeGreaterThan(0);
    expect(futureSteps.some((s) => s.id === "complete")).toBe(true);
  });
});

describe("the expected move", () => {
  it("is the event of the step's first edge; the other routes still advance but are not listed", () => {
    const edge = (target: string, eventName: string) => ({
      target,
      condition: "",
      isEvent: true,
      eventName,
      isError: false,
      isDeterministic: false,
    });
    const graph = {
      name: "x",
      start: "appetite",
      nodes: {
        appetite: {
          instruction: "",
          edges: [
            edge("tests", "python_file_opened"),
            edge("tests", "python_run_passed"),
            edge("complete", "python_test_passed@t"),
          ],
        },
        tests: { instruction: "", edges: [edge("complete", "python_test_passed@t")] },
        complete: { instruction: "", edges: [] },
      },
    } as unknown as Parameters<typeof expectedEvent>[0];
    expect(expectedEvent(graph, "appetite")).toBe("python_file_opened");
    expect(awaitingEvents(graph, "appetite")).toHaveLength(3);
    expect(expectedEvent(graph, "complete")).toBeNull();
    expect(stepsFor(graph, "appetite", []).find((s) => s.id === "appetite")?.expected).toBe("python_file_opened");
  });
});

describe("stepGateTests", () => {
  const step = (id: string, expected: string | null, current = false, returnsTo: string | null = null) => ({
    id,
    expected,
    current,
    returnsTo,
  });
  it("names the tests the current requirement waits on, in order", () => {
    expect(stepGateTests([step("a", "python_test_passed@t1+t2", true)])).toEqual(["t1", "t2"]);
  });
  it("uses the requirement a recovery step returns to", () => {
    const steps = [
      step("brief", "python_test_passed@t1"),
      step("read_error_brief", "python_test_rerun", true, "brief"),
    ];
    expect(stepGateTests(steps)).toEqual(["t1"]);
  });
  it("is empty when the step waits on no named test", () => {
    expect(stepGateTests([step("a", "python_file_opened", true)])).toEqual([]);
    expect(stepGateTests([])).toEqual([]);
  });
});
