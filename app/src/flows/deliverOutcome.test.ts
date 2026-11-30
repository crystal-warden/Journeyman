import { describe, expect, it } from "vitest";
import { parse, eventTarget } from "../prismpath/prismpath.mjs";
import type { FlowGraph } from "../prismpath/prismpath.mjs";
import { deliverOutcome } from "./observedEvents";
import type { ToolchainManifest } from "./toolchain";

/**
 * One `cargo test` run, delivered to a lesson shaped like 13.3: steps that each wait for their own
 * gate, a code review whose gate fails until the review is done, and error-reading steps on the bare
 * failure. The run's stdout is what cargo prints; the kernel is the real one.
 */
const spec: ToolchainManifest = {
  kind: "rust",
  commands: [
    {
      name: "test",
      argv: ["test"],
      passthrough_args: true,
      success_pattern: "test result: ok\\. [1-9]",
      stdout_artifacts: "^test (?:\\S+::)*(gate_\\w+) \\.\\.\\. ok$",
      events: {
        rerun: "cargo_test_rerun",
        passed: "cargo_test_passed",
        failed: "cargo_test_failed",
      },
    },
  ],
};

const lesson = `---
name: shaped-like-13-3
start: first
---

## first

Write the first capability.

-> second: on event cargo_test_passed@gate_one

## second

Write the second capability.

-> review: on event cargo_test_passed@gate_two
-> read_error: on event cargo_test_failed

## read_error

Read the failure.

-> second: on event cargo_test_rerun

## review

Fix the colleague's program.

-> complete: on event cargo_test_passed
-> read_review_error: on event cargo_test_failed

## read_review_error

Read the review failure.

-> review: on event cargo_test_rerun
-> complete: on event cargo_test_passed

## complete

Done.
`;

const graph = parse(lesson) as FlowGraph;

function at(start: string) {
  let position = start;
  return {
    emit: async (event: string) => {
      const next = eventTarget(graph, position, event);
      if (!next) return null;
      position = next;
      return next;
    },
    where: () => position,
  };
}

const out = (lines: string[], ok: boolean) =>
  [...lines, ok ? "test result: ok. 3 passed; 0 failed" : "test result: FAILED. 2 passed; 1 failed"].join("\n");

describe("deliverOutcome: the most specific observation wins", () => {
  it("a step whose own gate passed moves on, though a later step's gate still fails", async () => {
    const flow = at("second");
    const stdout = out(["test gate_one ... ok", "test gate_review ... FAILED", "test gate_two ... ok"], false);
    expect(await deliverOutcome(flow.emit, spec, "test", false, { stdout })).toEqual(["review"]);
    expect(flow.where()).toBe("review");
  });

  it("from the error-reading step, the rerun hop and the gate land in one run", async () => {
    const flow = at("read_error");
    const stdout = out(["test gate_one ... ok", "test gate_review ... FAILED", "test gate_two ... ok"], false);
    expect(await deliverOutcome(flow.emit, spec, "test", false, { stdout })).toEqual(["second", "review"]);
  });

  it("a learner ahead of the lesson moves through every step whose gate passed, in any print order", async () => {
    const flow = at("first");
    const stdout = out(["test gate_two ... ok", "test gate_one ... ok", "test gate_review ... FAILED"], false);
    expect(await deliverOutcome(flow.emit, spec, "test", false, { stdout })).toEqual(["second", "review"]);
  });

  it("with no gate of this step passing, the bare failure still routes to the error step", async () => {
    const flow = at("second");
    const stdout = out(["test gate_one ... ok", "test gate_two ... FAILED"], false);
    expect(await deliverOutcome(flow.emit, spec, "test", false, { stdout })).toEqual(["read_error"]);
  });

  it("a whole passing run completes the review", async () => {
    const flow = at("review");
    const stdout = out(["test gate_one ... ok", "test gate_review ... ok", "test gate_two ... ok"], true);
    expect(await deliverOutcome(flow.emit, spec, "test", true, { stdout })).toEqual(["complete"]);
  });

  it("a failing review run routes to the review's error step", async () => {
    const flow = at("review");
    const stdout = out(["test gate_one ... ok", "test gate_review ... FAILED", "test gate_two ... ok"], false);
    expect(await deliverOutcome(flow.emit, spec, "test", false, { stdout })).toEqual(["read_review_error"]);
  });
});
