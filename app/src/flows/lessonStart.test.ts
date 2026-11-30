import { describe, expect, it } from "vitest";
import { parse, eventTarget } from "../prismpath/prismpath.mjs";
import type { FlowGraph } from "../prismpath/prismpath.mjs";
import { deliverOutcomeToLesson, lessonNotStartedHint } from "./observedEvents";
import type { ToolchainManifest } from "./toolchain";

/**
 * A lesson whose files arrive when the learner opens its page ("It starts when you open its page"). Run before that,
 * the pack's test command ran the earlier lesson's files or none ("Ran 0 tests / NO TESTS RAN" in one
 * pack, a missing gates file in another), and the failure moved the new lesson to its error step (seen twice in
 * 2026-11). The kernel is the real one.
 */
const spec: ToolchainManifest = {
  kind: "python",
  binary: "python",
  commands: [
    {
      name: "test",
      program: "python",
      argv: ["-m", "unittest"],
      passthrough_args: true,
      stdout_artifacts: "^(test_\\w+) \\(.*\\) \\.\\.\\. ok$",
      events: { rerun: "python_test_rerun", passed: "python_test_passed", failed: "python_test_failed" },
    },
  ],
};

const lesson = `---
name: brief
start: brief
---

## brief

Write the brief.

-> done: on event python_test_passed
-> read_error_brief: on event python_test_failed

## read_error_brief

Read the failure.

-> brief: on event python_test_rerun

## done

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
    get position() {
      return position;
    },
  };
}

const noTests = {
  args: [],
  stdout: "",
  stderr:
    "\n----------------------------------------------------------------------\nRan 0 tests in 0.000s\n\nNO TESTS RAN\n",
};

describe("a toolchain outcome before the lesson has started", () => {
  it("does not move the lesson, and the test command gets the hint to open its page", async () => {
    const flow = at("brief");
    const { advanced, hint } = await deliverOutcomeToLesson(flow.emit, spec, "test", false, noTests, {
      started: false,
      label: "1.3 The brief",
    });
    expect(advanced).toEqual([]);
    expect(flow.position).toBe("brief");
    expect(hint).toBe(lessonNotStartedHint("1.3 The brief"));
    expect(hint).toContain("Open its page first");
    expect(hint).toContain("1.3 The brief");
  });

  it("gives no hint for a command other than the test command, and still moves nothing", async () => {
    const flow = at("brief");
    const { advanced, hint } = await deliverOutcomeToLesson(flow.emit, spec, "run", false, noTests, { started: false });
    expect(advanced).toEqual([]);
    expect(hint).toBeNull();
    expect(flow.position).toBe("brief");
  });

  it("moves the lesson as before once it has started", async () => {
    const flow = at("brief");
    const { advanced, hint } = await deliverOutcomeToLesson(flow.emit, spec, "test", false, noTests, {
      started: true,
      label: "1.3 The brief",
    });
    expect(advanced).toEqual(["read_error_brief"]);
    expect(flow.position).toBe("read_error_brief");
    expect(hint).toBeNull();
  });

  it("says it in learner prose, with no colon, semicolon or dash", () => {
    for (const h of [lessonNotStartedHint(), lessonNotStartedHint("first-program")]) {
      expect(h).not.toMatch(/[:;—–]/);
      expect(h).toContain("It starts when you open its page.");
    }
  });
});
