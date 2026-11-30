// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { act } from "react";
import { mount } from "../../a11y/axeRender";
import type { ToolchainManifest } from "../../flows/toolchain";
import type { LessonStart } from "../../flows/observedEvents";

// The terminal's outcome path (useAppTerminal's onCargoOutcome): a test run before the lesson on the panel has
// started (its page not opened, its files not delivered) reaches no flow and prints how to start the lesson; once it
// has started the same run is delivered as before. useTerminal is replaced so the test calls the outcome itself.
let captured: {
  onCargoOutcome: (sub: string, args: string[], success: boolean, stdout?: string, stderr?: string) => void;
} | null = null;
let lines: string[] = [];
vi.mock("../terminal/useTerminal", () => ({
  useTerminal: (props: typeof captured) => {
    captured = props;
    return {
      setTerminalLines: (f: (prev: string[]) => string[]) => {
        lines = f(lines);
      },
      executeTerminalCommand: () => {},
      programRunning: false,
      busy: false,
    };
  },
}));

import { useAppTerminal } from "./useAppTerminal";

const toolchain: ToolchainManifest = {
  kind: "python",
  binary: "python",
  commands: [
    {
      name: "test",
      program: "python",
      argv: ["-m", "unittest"],
      passthrough_args: true,
      events: { rerun: "python_test_rerun", passed: "python_test_passed", failed: "python_test_failed" },
    },
  ],
};

function Probe({ lessonStart, emit }: { lessonStart: LessonStart; emit: (e: string) => Promise<string | null> }) {
  useAppTerminal({
    capabilities: { locked: [] } as never,
    toolchain,
    pack: null,
    activeFile: "",
    guidedFlow: { emit },
    studySession: { record: () => {} },
    refreshWorkspaceFiles: async () => {},
    saveActiveFile: async () => {},
    openFile: () => {},
    workspaceReadyFor: null,
    handleStartDebug: async () => {},
    lessonStart,
  });
  return null;
}

const noTests = "\nRan 0 tests in 0.000s\n\nNO TESTS RAN\n";

describe("a test run before the lesson has started", () => {
  it("does not reach the lesson's flow and tells the learner to open its page", async () => {
    const emitted: string[] = [];
    const emit = async (e: string) => {
      emitted.push(e);
      return e === "python_test_failed" ? "read_error_brief" : null;
    };
    lines = [];
    const { unmount } = await mount(<Probe lessonStart={{ started: false, label: "1.3 The brief" }} emit={emit} />);
    await act(async () => {
      captured!.onCargoOutcome("test", [], false, "", noTests);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(emitted).toEqual([]);
    expect(lines.join("\n")).toContain("Your lesson 1.3 The brief has not started yet");
    expect(lines.join("\n")).toContain("Open its page first");
    await unmount();
  });

  it("is delivered as before once the lesson has started", async () => {
    const emitted: string[] = [];
    const emit = async (e: string) => {
      emitted.push(e);
      return e === "python_test_failed" ? "read_error_brief" : null;
    };
    lines = [];
    const { unmount } = await mount(<Probe lessonStart={{ started: true, label: "1.3 The brief" }} emit={emit} />);
    await act(async () => {
      captured!.onCargoOutcome("test", [], false, "", noTests);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(emitted).toContain("python_test_failed");
    expect(lines.join("\n")).not.toContain("has not started yet");
    await unmount();
  });
});
