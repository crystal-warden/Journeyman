import { describe, it, expect } from "vitest";
import { parse, run, portabilityViolations, isEvent, eventTarget } from "../prismpath/prismpath.mjs";
import type { FlowGraph } from "../prismpath/prismpath.mjs";
// Vite serves the lesson as a string, so the same import works in the app and in tests.
import flowText from "./__fixtures__/guided_path.md?raw";

/**
 * Drive the flow by feeding it a sequence of events, the way the app will: each step emits an
 * event (file opened, cargo finished, mentor replied) and the kernel decides where that leads.
 * Using `eventTarget` keeps this honest — the transitions come from the flow document, not from
 * anything restated here.
 */
function walk(graph: FlowGraph, events: string[]): string[] {
  let node = graph.start;
  const path = [node];
  for (const ev of events) {
    const next = eventTarget(graph, node, ev);
    if (!next) break;
    node = next;
    path.push(node);
  }
  return path;
}

describe("guided path as a PrismPath P0 flow", () => {
  const graph = parse(flowText);

  it("parses into the steps the lesson declares", () => {
    expect(graph.name).toBe("guided_path_rust_intro");
    expect(graph.start).toBe("inspect_main");
    expect(Object.keys(graph.nodes).sort()).toEqual([
      "ask_mentor",
      "compiler_check",
      "complete",
      "inspect_main",
      "read_error",
    ]);
  });

  it("is portable: no semantic edge, so it runs on the floor tier with no model", () => {
    // This is the guarantee the hand-coded checklist could only promise by convention. A
    // semantic edge here would make the kernel refuse the flow instead of quietly needing a GPU.
    expect(portabilityViolations(graph)).toEqual([]);
  });

  it("uses only event edges (deterministic transitions)", () => {
    for (const [name, node] of Object.entries(graph.nodes)) {
      for (const [, condition] of node.edges) {
        expect(isEvent(condition), `${name}: ${condition} should be an event edge`).toBe(true);
      }
    }
  });

  it("walks the happy path to completion", () => {
    const path = walk(graph, ["main_rs_opened", "cargo_check_passed", "mentor_replied"]);
    expect(path).toEqual(["inspect_main", "compiler_check", "ask_mentor", "complete"]);
  });

  it("routes a failing compile into the error-reading step and loops back", () => {
    // The behaviour the three hardcoded checkboxes could not express at all: a learner whose
    // code does not compile is taught to read the error, then returns to the check.
    const path = walk(graph, [
      "main_rs_opened",
      "cargo_check_failed",
      "cargo_check_rerun",
      "cargo_check_passed",
      "mentor_replied",
    ]);
    expect(path).toEqual(["inspect_main", "compiler_check", "read_error", "compiler_check", "ask_mentor", "complete"]);
  });

  it("survives repeated failures without losing its place", () => {
    const path = walk(graph, [
      "main_rs_opened",
      "cargo_check_failed",
      "cargo_check_rerun",
      "cargo_check_failed",
      "cargo_check_rerun",
      "cargo_check_passed",
      "mentor_replied",
    ]);
    expect(path[path.length - 1]).toBe("complete");
    expect(path.filter((n) => n === "read_error")).toHaveLength(2);
  });

  it("ignores events that do not apply to the current step", () => {
    // A stray cargo event while the learner is still opening the file must not skip step 1.
    const path = walk(graph, ["cargo_check_passed"]);
    expect(path).toEqual(["inspect_main"]);
  });

  it("terminates: the final step has no outgoing edges", () => {
    expect(graph.nodes.complete.edges).toEqual([]);
  });

  it("suspends on the kernel's engine awaiting the step's event", () => {
    // This pins the app-integration contract. A lesson step is not something an agent decides its
    // way out of — it waits for the learner. Returning `wait: true` parks the flow, and the engine
    // reports exactly which events would advance it, so the UI can render "what to do next" from
    // the flow rather than from hardcoded copy.
    //
    // `run` also refuses a non-portable flow up front, so getting this far is itself proof the
    // lesson is floor-tier safe.
    const result = run(graph, () => ({ wait: true }), { maxSteps: 25 });

    expect(result.stopped).toBe("waiting");
    expect(result.path).toEqual(["inspect_main"]);
    expect(result.pending).not.toBeNull();
    expect(result.pending?.node).toBe("inspect_main");
    expect(result.pending?.awaiting).toEqual(["main_rs_opened"]);
  });

  it("reports both branches as awaited events at the compile step", () => {
    const result = run(graph, () => ({ wait: true }), {
      maxSteps: 25,
      start: "compiler_check",
    });
    expect(result.stopped).toBe("waiting");
    expect(result.pending?.awaiting).toBeDefined();
    expect([...(result.pending?.awaiting ?? [])].sort()).toEqual(["cargo_check_failed", "cargo_check_passed"]);
  });
});
