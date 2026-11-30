// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ToolchainManifest } from "../../flows/toolchain";
import { createIndexScheduler, indexesFile, useBackgroundIndex } from "./backgroundIndex";
import { notifyWorkspaceSaved } from "../app/workspaceSaves";
import { afterRun } from "./diagnostics";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

/** A run the test finishes when it chooses. */
function controlledRun() {
  const finishers: Array<() => void> = [];
  const run = vi.fn(() => new Promise<void>((resolve) => finishers.push(resolve)));
  return { run, finish: () => finishers.shift()?.() };
}

// Let a finished run's promise callbacks settle.
const settle = () =>
  act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

describe("the code map's background index", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs one index for a burst of saves, two seconds after the last", () => {
    const { run } = controlledRun();
    const s = createIndexScheduler({ run });
    s.saved();
    vi.advanceTimersByTime(1500);
    s.saved();
    vi.advanceTimersByTime(1500);
    s.saved();
    vi.advanceTimersByTime(1999);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10_000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("queues exactly one more run for any number of saves during a run, and never runs two at once", async () => {
    const { run, finish } = controlledRun();
    const s = createIndexScheduler({ run });
    s.saved();
    vi.advanceTimersByTime(2000);
    expect(run).toHaveBeenCalledTimes(1);
    s.saved();
    s.saved();
    s.saved();
    vi.advanceTimersByTime(10_000);
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await settle();
    vi.advanceTimersByTime(2000);
    expect(run).toHaveBeenCalledTimes(2);
    finish();
    await settle();
    vi.advanceTimersByTime(10_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("waits while a program or test runs, then indexes once it has finished", () => {
    const { run } = controlledRun();
    let busy = true;
    const s = createIndexScheduler({ run, isBusy: () => busy });
    s.saved();
    vi.advanceTimersByTime(8000);
    expect(run).not.toHaveBeenCalled();
    busy = false;
    vi.advanceTimersByTime(2000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("logs a failed run and keeps working", async () => {
    const log = vi.fn();
    const run = vi.fn().mockRejectedValueOnce(new Error("no python")).mockResolvedValue({ files: 1, changed: 1 });
    const s = createIndexScheduler({ run, log });
    s.saved();
    vi.advanceTimersByTime(2000);
    await settle();
    expect(log).toHaveBeenCalledTimes(1);
    s.saved();
    vi.advanceTimersByTime(2000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("runs nothing when a command started since the last save already covers it", () => {
    const { run } = controlledRun();
    let needed = false;
    const s = createIndexScheduler({ run, needed: () => needed });
    s.saved();
    vi.advanceTimersByTime(2000);
    expect(run).not.toHaveBeenCalled();
    needed = true;
    s.saved();
    vi.advanceTimersByTime(2000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("starts nothing once disposed", () => {
    const { run } = controlledRun();
    const s = createIndexScheduler({ run });
    s.saved();
    s.dispose();
    vi.advanceTimersByTime(10_000);
    expect(run).not.toHaveBeenCalled();
  });

  it("indexes after Python files only", () => {
    expect(indexesFile("qdesk/rules.py")).toBe(true);
    expect(indexesFile("stubs/rules.pyi")).toBe(true);
    expect(indexesFile("notes.md")).toBe(false);
    expect(indexesFile("data/defects.csv")).toBe(false);
  });
});

describe("indexing after saves in the app", () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockReset();
    invoke.mockResolvedValue({ stdout: '{"files": 1, "changed": 1}', stderr: "", success: true });
    host = document.createElement("div");
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  function Harness({ toolchain, busy = false }: { toolchain: ToolchainManifest; busy?: boolean }) {
    useBackgroundIndex(toolchain, () => busy);
    return null;
  }
  const codemapCalls = () =>
    invoke.mock.calls.filter(([cmd, a]) => cmd === "run_toolchain" && (a as { command: string }).command === "codemap");

  it("runs the pack's codemap index command after a Python save", async () => {
    const withMap = { commands: [{ name: "run" }, { name: "codemap" }] } as unknown as ToolchainManifest;
    act(() => root.render(<Harness toolchain={withMap} />));
    notifyWorkspaceSaved("qdesk/rules.py");
    notifyWorkspaceSaved("notes.md");
    vi.advanceTimersByTime(2000);
    await settle();
    expect(codemapCalls()).toHaveLength(1);
    expect((codemapCalls()[0][1] as { args: string[] }).args).toEqual(["--json", "index"]);
  });

  it("never indexes for a pack without a codemap command", () => {
    const withoutMap = { commands: [{ name: "run" }, { name: "test" }] } as unknown as ToolchainManifest;
    act(() => root.render(<Harness toolchain={withoutMap} />));
    notifyWorkspaceSaved("qdesk/rules.py");
    vi.advanceTimersByTime(10_000);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("costs one index for ten saves in five seconds", async () => {
    const withMap = { commands: [{ name: "codemap" }] } as unknown as ToolchainManifest;
    act(() => root.render(<Harness toolchain={withMap} />));
    for (let i = 0; i < 10; i++) {
      notifyWorkspaceSaved(`qdesk/m${i}.py`);
      vi.advanceTimersByTime(500);
    }
    vi.advanceTimersByTime(2000);
    await settle();
    vi.advanceTimersByTime(10_000);
    await settle();
    expect(codemapCalls()).toHaveLength(1);
  });

  it("leaves a save to the after-run of the test run that follows it, instead of indexing again after it", async () => {
    const withMap = { commands: [{ name: "codemap" }] } as unknown as ToolchainManifest;
    act(() => root.render(<Harness toolchain={withMap} />));
    notifyWorkspaceSaved("qdesk/rules.py");
    vi.advanceTimersByTime(500);
    const run = afterRun(withMap, "test_x (gates.test_y.Gate.test_x) ... ok\n");
    vi.advanceTimersByTime(10_000);
    await settle();
    await run.catch(() => undefined);
    vi.advanceTimersByTime(10_000);
    await settle();
    const args = codemapCalls().map(([, a]) => (a as { args: string[] }).args[1]);
    expect(args).toEqual(["after-run"]);
  });

  it("does not start while the terminal runs a program", async () => {
    const withMap = { commands: [{ name: "codemap" }] } as unknown as ToolchainManifest;
    act(() => root.render(<Harness toolchain={withMap} busy />));
    notifyWorkspaceSaved("qdesk/rules.py");
    vi.advanceTimersByTime(10_000);
    expect(codemapCalls()).toHaveLength(0);
    act(() => root.render(<Harness toolchain={withMap} busy={false} />));
    vi.advanceTimersByTime(2000);
    await settle();
    expect(codemapCalls()).toHaveLength(1);
  });
});
