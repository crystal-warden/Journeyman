import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { LessonPanel } from "./LessonPanel";
import { buildXstateKernel } from "../../flows/xstateKernel";
import { isTerminal, stepsFor } from "../../flows/guidedFlow";
import { awaitingEvents } from "../../flows/guidedFlow";

// The shape of lib-zipapp: a second requirement ("serve") and a closing step that carries the optional "Try it".
// Every edge into the closing step waits on all of the lesson's tests, so Next, which the panel shows only on
// the closing step, can only appear when every required test has passed.
const A = "test_gate_the_desk_runs_from_one_file";
const B = "test_gate_the_archive_serves_the_desk";
const lesson = `---
name: zip
start: brief
---

## brief

Package the desk.

-> serve: on event python_test_passed@${A}
-> complete: on event python_test_passed@${A}+${B}
-> read_error_brief: on event python_test_failed

## serve

Serve the desk from the archive.

-> complete: on event python_test_passed@${A}+${B}
-> read_error_serve: on event python_test_failed

## read_error_brief

Read it.

-> brief: on event python_test_rerun
-> complete: on event python_test_passed@${A}+${B}

## read_error_serve

Read it.

-> serve: on event python_test_rerun
-> complete: on event python_test_passed@${A}+${B}

## complete

Done. **Try it.** Optional.
`;

function panel(complete: boolean, next: { label: string; go: () => void } | null): string {
  return renderToString(
    <LessonPanel
      lessonTitle="6.16"
      steps={[]}
      awaiting={[]}
      complete={complete}
      toolchain={null}
      programRunning={false}
      onRun={() => undefined}
      onShowQuestions={() => undefined}
      onRestart={() => undefined}
      next={next}
    />,
  );
}

describe("Next waits for every required step", () => {
  const next = { label: "6.17", go: () => undefined };

  it("is not shown while a required step is pending", async () => {
    const kernel = buildXstateKernel();
    const graph = await kernel.loadGraph(lesson);
    // the first test passes: the flow moves to the pending "serve" step, which is not the end of the lesson
    expect(await kernel.advance("brief", `python_test_passed@${A}`, lesson)).toBe("serve");
    expect(isTerminal(graph, "serve")).toBe(false);
    expect(panel(isTerminal(graph, "serve"), next)).not.toContain('data-qa="now-next"');
    // the second test alone, or a failure, never reaches the end
    expect(await kernel.advance("serve", `python_test_passed@${B}`, lesson)).toBeNull();
    expect(await kernel.advance("serve", "python_test_failed", lesson)).toBe("read_error_serve");
  });

  it("is shown only once the run has passed every test the lesson waits on, even when one run passes them all", async () => {
    const kernel = buildXstateKernel();
    const graph = await kernel.loadGraph(lesson);
    for (const from of ["brief", "serve", "read_error_brief", "read_error_serve"]) {
      expect(awaitingEvents(graph, from)).toContain(`python_test_passed@${A}+${B}`);
      expect(await kernel.advance(from, `python_test_passed@${A}+${B}`, lesson)).toBe("complete");
    }
    // a run passing everything at the first step skips the "serve" step because its test has passed; that is the gate
    const steps = stepsFor(graph, "complete", ["brief", "complete"]);
    expect(steps.find((s) => s.id === "serve")?.visited).toBe(false);
    expect(isTerminal(graph, "complete")).toBe(true);
    expect(panel(true, next)).toContain('data-qa="now-next"');
  });

  it("does not wait for the optional Try it, which is the closing's own text", () => {
    expect(panel(true, next)).toContain('data-qa="now-next"');
  });
});
