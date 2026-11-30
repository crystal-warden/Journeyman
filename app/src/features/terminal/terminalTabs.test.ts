import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { useTerminal } from "./useTerminal";
import type { ToolchainManifest } from "../../flows/toolchain";

// Setup browser globals for React 19 act environment in Node
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const win = {
  __TAURI_INTERNALS__: {},
  HTMLElement: class {},
  HTMLIFrameElement: class {},
};
(globalThis as unknown as { window: unknown }).window = win;

if (typeof globalThis.HTMLElement === "undefined") {
  globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
}
if (typeof globalThis.HTMLIFrameElement === "undefined") {
  globalThis.HTMLIFrameElement = win.HTMLIFrameElement as unknown as typeof HTMLIFrameElement;
}

const mockListeners = new Map<string, Array<(event: { payload: unknown }) => void>>();
const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, cb: (payload: { payload: unknown }) => void) => {
    let list = mockListeners.get(event);
    if (!list) {
      list = [];
      mockListeners.set(event, list);
    }
    list.push(cb);
    return Promise.resolve(() => {
      const idx = list!.indexOf(cb);
      if (idx >= 0) list!.splice(idx, 1);
    });
  }),
}));

function emitInteractive(payload: unknown) {
  const callbacks = mockListeners.get("interactive") ?? [];
  for (const cb of callbacks) {
    cb({ payload });
  }
}

type ListenerFn = (e?: unknown) => void;

function renderHook<T>(callback: () => T) {
  const result = { current: null as unknown as T };
  function TestComp() {
    result.current = callback();
    return null;
  }
  const listeners: Record<string, ListenerFn[]> = {};
  const container = {
    nodeType: 1,
    tagName: "DIV",
    nodeName: "DIV",
    addEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
      listeners[type] = listeners[type] || [];
      listeners[type].push(fn as ListenerFn);
    },
    removeEventListener: (type: string, fn: EventListenerOrEventListenerObject) => {
      listeners[type] = (listeners[type] || []).filter((f) => f !== fn);
    },
    appendChild: () => {},
    removeChild: () => {},
    childNodes: [],
    ownerDocument: globalThis.document,
  };
  const root = createRoot(container as unknown as HTMLElement);
  act(() => {
    root.render(React.createElement(TestComp));
  });
  return {
    result,
    unmount: () => {
      act(() => {
        root.unmount();
      });
    },
  };
}

describe("terminal tabs: multi-tab isolation and execution", () => {
  let originalDocument: unknown;

  beforeEach(() => {
    originalDocument = globalThis.document;

    (globalThis as unknown as { window: unknown }).window = win;

    globalThis.document = {
      createElement: (tag: string) => ({
        nodeType: 1,
        tagName: tag.toUpperCase(),
        nodeName: tag.toUpperCase(),
        addEventListener: () => {},
        removeEventListener: () => {},
        style: {},
        setAttribute: () => {},
        getAttribute: () => null,
        appendChild: () => {},
        removeChild: () => {},
        childNodes: [],
      }),
      createTextNode: () => ({ nodeType: 3 }),
      addEventListener: () => {},
      removeEventListener: () => {},
      defaultView: win,
    } as unknown as Document;

    mockListeners.clear();
    mockInvoke.mockReset();
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "run_interactive") {
        return Promise.resolve({ started: true });
      }
      if (cmd === "run_cargo_command") {
        return Promise.resolve({
          success: true,
          code: 0,
          stdout: "test result: ok. 1 passed;\n",
          stderr: "",
        });
      }
      return Promise.resolve(null);
    });
  });

  afterEach(async () => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    globalThis.document = originalDocument as Document;
  });

  const testToolchain: ToolchainManifest = {
    kind: "rust",
    binary: "cargo",
    files: { corpus: "corpus.json" },
    commands: [
      {
        name: "test",
        argv: ["test"],
        passthrough_args: true,
        events: { passed: "cargo_test_passed", failed: "cargo_test_failed" },
      },
      {
        name: "run",
        argv: ["run"],
        passthrough_args: true,
        events: { passed: "cargo_run_passed", failed: "cargo_run_failed" },
      },
    ],
  } as unknown as ToolchainManifest;

  it("two tabs keep separate lines and running state", async () => {
    const onCargoOutcome = vi.fn();
    const { result, unmount } = renderHook(() =>
      useTerminal({
        capabilities: { enabled: [], locked: [] },
        toolchain: testToolchain,
        onCargoOutcome,
        onSetupEvent: () => {},
        runCompileCheck: () => ({ success: true, output: "" }),
        activeFile: "src/main.rs",
      }),
    );

    // Initial state: 1 tab
    expect(result.current.tabs.length).toBe(1);
    expect(result.current.activeTabIndex).toBe(1);
    const tab1Id = result.current.tabs[0].id;

    // Add a second tab
    act(() => {
      result.current.createTab();
    });

    expect(result.current.tabs.length).toBe(2);
    expect(result.current.activeTabIndex).toBe(2);
    const tab2Id = result.current.tabs[1].id;
    expect(tab1Id).not.toBe(tab2Id);

    // Tab 1 and Tab 2 have their own lines
    await act(async () => {
      result.current.executeTerminalCommand("echo tab1", 1);
    });
    await act(async () => {
      result.current.executeTerminalCommand("echo tab2", 2);
    });

    const tab1Lines = result.current.tabs[0].lines;
    const tab2Lines = result.current.tabs[1].lines;

    // Both tabs keep their own lines separated
    expect(tab1Lines.some((l) => l.includes("echo tab1"))).toBe(true);
    expect(tab1Lines.some((l) => l.includes("echo tab2"))).toBe(false);

    expect(tab2Lines.some((l) => l.includes("echo tab2"))).toBe(true);
    expect(tab2Lines.some((l) => l.includes("echo tab1"))).toBe(false);

    // Tab 2 starts a running program
    await act(async () => {
      result.current.executeTerminalCommand("cargo run", 2);
    });

    // Tab 2 is running; Tab 1 is not running
    expect(result.current.isTabRunning(2)).toBe(true);
    expect(result.current.isTabRunning(1)).toBe(false);
    expect(result.current.tabs[1].programRunning).toBe(true);
    expect(result.current.tabs[0].programRunning).toBe(false);

    // Switching active tab to Tab 1 never stops Tab 2 program
    act(() => {
      result.current.setActiveTabIndex(1);
    });

    expect(result.current.activeTabIndex).toBe(1);
    expect(result.current.isTabRunning(2)).toBe(true);
    expect(result.current.isTabRunning(1)).toBe(false);
    expect(result.current.tabs[1].programRunning).toBe(true);

    // Stream output into Tab 2 using its run_id
    act(() => {
      emitInteractive({
        kind: "output",
        stream: "stdout",
        text: "listening on port 3000\n",
        run_id: tab2Id,
      });
    });

    expect(result.current.tabs[1].lines.some((l) => l.includes("listening on port 3000"))).toBe(true);
    expect(result.current.tabs[0].lines.some((l) => l.includes("listening on port 3000"))).toBe(false);

    // Tab 2 program exits (the command that started it finishes a moment later, as its promise settles)
    await act(async () => {
      emitInteractive({
        kind: "exit",
        success: true,
        code: 0,
        stdout: "",
        stderr: "",
        timed_out: false,
        run_id: tab2Id,
      });
    });

    expect(result.current.isTabRunning(2)).toBe(false);

    unmount();
  });

  it("a test run in tab 2 still delivers its outcome", async () => {
    const onCargoOutcome = vi.fn();
    const beforeToolchainRun = vi.fn().mockResolvedValue([]);

    const { result, unmount } = renderHook(() =>
      useTerminal({
        capabilities: { enabled: [], locked: [] },
        toolchain: testToolchain,
        onCargoOutcome,
        onSetupEvent: () => {},
        runCompileCheck: () => ({ success: true, output: "" }),
        activeFile: "src/main.rs",
        beforeToolchainRun,
      }),
    );

    // Open second tab
    act(() => {
      result.current.createTab();
    });
    expect(result.current.tabs.length).toBe(2);

    // Run test in tab 2
    await act(async () => {
      result.current.executeTerminalCommand("cargo test", 2);
    });

    expect(beforeToolchainRun).toHaveBeenCalledWith("test", expect.any(Array), expect.any(String));
    // onCargoOutcome was delivered from tab 2!
    expect(onCargoOutcome).toHaveBeenCalledWith("test", [], true, "test result: ok. 1 passed;\n", "");

    // Tab 2 has received output
    expect(result.current.tabs[1].lines.some((l) => l.includes("1 passed"))).toBe(true);

    // Tab 1 was not affected
    expect(result.current.tabs[0].lines.some((l) => l.includes("1 passed"))).toBe(false);

    unmount();
  });

  it("a hung test run can be stopped, carries its tab id, and is shown as stopped, not as a failure", async () => {
    const onCargoOutcome = vi.fn();
    let finish: (out: unknown) => void = () => {};
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "run_cargo_command")
        return new Promise((resolve) => {
          finish = resolve;
        });
      return Promise.resolve(null);
    });
    const { result, unmount } = renderHook(() =>
      useTerminal({
        capabilities: { enabled: [], locked: [] },
        toolchain: testToolchain,
        onCargoOutcome,
        onSetupEvent: () => {},
        runCompileCheck: () => ({ success: true, output: "" }),
        activeFile: "src/main.rs",
      }),
    );
    const tabId = result.current.tabs[0].id;

    await act(async () => {
      result.current.executeTerminalCommand("cargo test");
    });
    // The tab is busy (not running: the input line is not its stdin), and Ctrl+C and Stop apply to a busy tab.
    expect(result.current.programRunning).toBe(false);
    expect(result.current.busy).toBe(true);
    expect(mockInvoke).toHaveBeenCalledWith(
      "run_cargo_command",
      expect.objectContaining({ subcommand: "test", runId: tabId }),
    );

    act(() => {
      result.current.interruptProgram();
    });
    expect(mockInvoke).toHaveBeenCalledWith("interactive_stop", { runId: tabId });

    await act(async () => {
      finish({ success: false, code: 130, stdout: "started\n", stderr: "\nStopped.\n", stopped: true });
    });
    expect(result.current.busy).toBe(false);
    expect(result.current.terminalLines.some((l) => l.includes("[stopped]"))).toBe(true);
    expect(result.current.terminalLines.some((l) => l.includes("started"))).toBe(true);
    expect(onCargoOutcome).not.toHaveBeenCalled();

    unmount();
  });

  it("Ctrl+D ends input on an empty line and sends typed text, without a newline, otherwise", async () => {
    const { result, unmount } = renderHook(() =>
      useTerminal({
        capabilities: { enabled: [], locked: [] },
        toolchain: testToolchain,
        onCargoOutcome: () => {},
        onSetupEvent: () => {},
        runCompileCheck: () => ({ success: true, output: "" }),
        activeFile: "src/main.rs",
      }),
    );
    const tabId = result.current.tabs[0].id;
    await act(async () => {
      result.current.executeTerminalCommand("cargo run");
    });
    expect(result.current.programRunning).toBe(true);

    // Text on the line: Ctrl+D sends it as it is and the program keeps its input.
    act(() => result.current.setTerminalInput("tail"));
    act(() => result.current.endProgramInput());
    expect(mockInvoke).toHaveBeenCalledWith("interactive_input", { line: "tail", runId: tabId, newline: false });
    expect(mockInvoke).not.toHaveBeenCalledWith("interactive_eof", expect.anything());
    expect(result.current.terminalInput).toBe("");

    // An empty line: one Ctrl+D is end-of-file.
    act(() => result.current.endProgramInput());
    expect(mockInvoke).toHaveBeenCalledWith("interactive_eof", { runId: tabId });

    unmount();
  });

  it("closing a tab interrupts its program", async () => {
    const onCargoOutcome = vi.fn();
    const { result, unmount } = renderHook(() =>
      useTerminal({
        capabilities: { enabled: [], locked: [] },
        toolchain: testToolchain,
        onCargoOutcome,
        onSetupEvent: () => {},
        runCompileCheck: () => ({ success: true, output: "" }),
        activeFile: "src/main.rs",
      }),
    );

    // Open tab 2
    act(() => {
      result.current.createTab();
    });
    expect(result.current.tabs.length).toBe(2);
    const tab2Id = result.current.tabs[1].id;

    // Start program in tab 2
    await act(async () => {
      result.current.executeTerminalCommand("cargo run", 2);
    });
    expect(result.current.isTabRunning(2)).toBe(true);

    // Closing tab 2 interrupts the running program first
    act(() => {
      result.current.closeTab(2);
    });

    expect(mockInvoke).toHaveBeenCalledWith("interactive_stop", { runId: tab2Id });
    expect(result.current.tabs.length).toBe(1);
    expect(result.current.activeTabIndex).toBe(1);

    // Tab 1 cannot be closed
    act(() => {
      result.current.closeTab(1);
    });
    expect(result.current.tabs.length).toBe(1);

    // Cannot exceed 3 tabs
    act(() => {
      result.current.createTab(); // tab 2
    });
    act(() => {
      result.current.createTab(); // tab 3
    });
    expect(result.current.tabs.length).toBe(3);

    act(() => {
      result.current.createTab(); // attempt tab 4 (rejected)
    });
    expect(result.current.tabs.length).toBe(3);

    unmount();
  });

  // A test run, a check and a tool call return their whole output at once, so the tab is never `programRunning` (the
  // input line is not a program's stdin). The tab is busy until the command's output is in, and a driver waiting on
  // "not running" waits on that (on a slow virtual machine, 2026-11-06, the summary was read before it arrived).
  it("a batch command keeps its tab busy, not running, until its output is in the terminal", async () => {
    let finish: (v: unknown) => void = () => {};
    mockInvoke.mockImplementation((cmd: string) =>
      cmd === "run_cargo_command"
        ? new Promise((resolve) => {
            finish = resolve;
          })
        : Promise.resolve(null),
    );
    const { result, unmount } = renderHook(() =>
      useTerminal({
        capabilities: { enabled: [], locked: [] },
        toolchain: testToolchain,
        onCargoOutcome: vi.fn(),
        onSetupEvent: () => {},
        runCompileCheck: () => ({ success: true, output: "" }),
        activeFile: "src/main.rs",
      }),
    );
    expect(result.current.isTabRunning(1)).toBe(false);

    await act(async () => {
      result.current.executeTerminalCommand("cargo test", 1);
    });
    expect(result.current.tabs[0].programRunning).toBe(false);
    expect(result.current.tabs[0].busy).toBe(true);
    expect(result.current.isTabRunning(1)).toBe(true);
    expect(result.current.tabs[0].lines.some((l) => l.includes("test result"))).toBe(false);

    await act(async () => {
      finish({ success: true, code: 0, stdout: "test result: ok. 1 passed;\n", stderr: "" });
    });
    expect(result.current.tabs[0].busy).toBe(false);
    expect(result.current.isTabRunning(1)).toBe(false);
    expect(result.current.tabs[0].lines.some((l) => l.includes("test result: ok"))).toBe(true);
    unmount();
  });
  // A program that ends before the start call has answered (a fast one, or a slow reply) sent its exit event to a tab
  // that was not yet waiting for it, so the command waited for ever: the tab stayed busy after "[process exited]", and
  // Stop and Ctrl+C found nothing to stop (2026-11-09).
  it("a program whose exit arrives before its start call answers leaves the tab idle", async () => {
    const { result, unmount } = renderHook(() =>
      useTerminal({
        capabilities: { enabled: [], locked: [] },
        toolchain: testToolchain,
        onCargoOutcome: vi.fn(),
        onSetupEvent: () => {},
        runCompileCheck: () => ({ success: true, output: "" }),
        activeFile: "src/main.rs",
      }),
    );
    const tabId = result.current.tabs[0].id;
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "run_interactive") {
        emitInteractive({
          kind: "exit",
          success: true,
          code: 0,
          stdout: "",
          stderr: "",
          timed_out: false,
          run_id: tabId,
        });
        return Promise.resolve({ started: true });
      }
      return Promise.resolve(null);
    });
    await act(async () => {
      result.current.executeTerminalCommand("cargo run", 1);
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 5));
    });
    expect(result.current.tabs[0].lines.some((l) => l.includes("[process exited with code 0]"))).toBe(true);
    expect(result.current.tabs[0].programRunning).toBe(false);
    expect(result.current.tabs[0].busy).toBe(false);
    expect(result.current.isTabRunning(1)).toBe(false);
    unmount();
  });

  // Whatever kept a tab busy, Stop clears it when the backend has nothing running for the tab.
  it("Stop clears a busy tab when the backend has nothing running for it, and leaves a running batch alone", async () => {
    const { result, unmount } = renderHook(() =>
      useTerminal({
        capabilities: { enabled: [], locked: [] },
        toolchain: testToolchain,
        onCargoOutcome: vi.fn(),
        onSetupEvent: () => {},
        runCompileCheck: () => ({ success: true, output: "" }),
        activeFile: "src/main.rs",
      }),
    );
    const tabId = result.current.tabs[0].id;
    let finish: (out: unknown) => void = () => {};
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "run_cargo_command")
        return new Promise((resolve) => {
          finish = resolve;
        });
      if (cmd === "interactive_stop") return Promise.reject("no program is running");
      return Promise.resolve(null);
    });
    await act(async () => {
      result.current.executeTerminalCommand("cargo test", 1);
    });
    expect(result.current.tabs[0].busy).toBe(true);
    await act(async () => {
      result.current.interruptProgram();
    });
    expect(mockInvoke).toHaveBeenCalledWith("interactive_stop", { runId: tabId });
    expect(result.current.tabs[0].busy).toBe(false);
    expect(result.current.isTabRunning(1)).toBe(false);

    // The abandoned command's late answer does not undo the next command's busy state.
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === "run_cargo_command") return new Promise(() => {});
      return Promise.resolve(null);
    });
    await act(async () => {
      result.current.executeTerminalCommand("cargo test", 1);
    });
    expect(result.current.tabs[0].busy).toBe(true);
    await act(async () => {
      finish({ success: true, code: 0, stdout: "", stderr: "" });
    });
    expect(result.current.tabs[0].busy).toBe(true);
    unmount();
  });
});
