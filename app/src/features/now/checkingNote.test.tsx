// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { LessonPanel } from "./LessonPanel";
import { stepsFor } from "../../flows/guidedFlow";
import type { KernelGraph } from "../../flows/kernelClient";
import { useRunChecking } from "./lastRun";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const edge = {
  target: "complete",
  condition: "on event python_test_passed",
  isEvent: true,
  eventName: "python_test_passed",
  isError: false,
  isDeterministic: false,
};
const graph: KernelGraph = {
  name: "lesson",
  start: "brief",
  nodes: { brief: { instruction: "**Find the night**", edges: [edge] }, complete: { instruction: "Done.", edges: [] } },
};

describe("the lesson panel's checking note", () => {
  it("shows from a test run's start until its outcome has been delivered, and not after a stop", () => {
    const el = document.createElement("div");
    const root = createRoot(el);
    act(() =>
      root.render(
        createElement(LessonPanel, {
          lessonTitle: "1.1 Nights",
          steps: stepsFor(graph, "brief", ["brief"]),
          awaiting: [],
          complete: false,
          toolchain: null,
          programRunning: false,
          onRun: () => undefined,
          onShowQuestions: () => undefined,
          onRestart: () => undefined,
          next: null,
        }),
      ),
    );
    const note = () => el.querySelector('[data-qa="now-checking"]');
    expect(note()).toBeNull();
    act(() => useRunChecking.getState().start());
    expect(note()?.textContent).toBe("Checking the run…");
    expect(note()?.getAttribute("role")).toBe("status");
    act(() => useRunChecking.getState().exited());
    expect(note()).not.toBeNull();
    act(() => useRunChecking.getState().delivered());
    expect(note()).toBeNull();
    act(() => useRunChecking.getState().start());
    act(() => useRunChecking.getState().idle());
    expect(note()).toBeNull();
    act(() => root.unmount());
  });
});
