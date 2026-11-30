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

/**
 * A program that prints without end (`while True: print(...)`) must leave the terminal bounded and responsive:
 * the lines kept are capped by count, by line length and by total characters, and the stderr scratch buffer
 * a Python run keeps for marked lines does not grow with the run. The backend sends at most about 4 MB per run
 * in batches of at most 64 KB (execution/output_flow.rs); this feeds the webview that much, and more.
 */
describe("terminal output flood", () => {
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
    mockInvoke.mockResolvedValue(null);
  });

  afterEach(async () => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    globalThis.document = originalDocument as Document;
  });

  const python = {
    kind: "python",
    binary: "python3",
    debugger: "jmdebug/1",
    files: { corpus: "corpus.json" },
    commands: [{ name: "run", argv: ["{file}"], passthrough_args: true }],
  } as unknown as ToolchainManifest;

  function mount(toolchain: ToolchainManifest) {
    return renderHook(() =>
      useTerminal({
        capabilities: { enabled: [], locked: [] },
        toolchain,
        onCargoOutcome: () => {},
        onSetupEvent: () => {},
        runCompileCheck: () => ({ success: true, output: "" }),
        activeFile: "main.py",
      }),
    );
  }

  it("keeps at most the line, per-line and total character bounds however much stdout arrives", () => {
    const { result, unmount } = mount(python);
    const id = result.current.tabs[0].id;
    const batch = "a line of output that a beginner printed in a loop\n".repeat(1200).slice(0, 60_000); // ~60 KB, as the backend batches
    const started = performance.now();
    for (let i = 0; i < 100; i++) {
      act(() => emitInteractive({ kind: "output", stream: "stdout", text: batch, run_id: id }));
    }
    const elapsed = performance.now() - started;
    const lines = result.current.tabs[0].lines;
    expect(lines.length).toBeLessThanOrEqual(2000);
    const total = lines.reduce((n, l) => n + l.length, 0);
    expect(total).toBeLessThanOrEqual(1_000_000);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(4096 + 20);
    expect(elapsed).toBeLessThan(5000); // 6 MB through the real hook stays quick
    unmount();
  });

  it("cuts a single enormous line instead of holding it", () => {
    const { result, unmount } = mount(python);
    const id = result.current.tabs[0].id;
    // print("x" * 10**6, end="") arrives in pieces and never sends a newline
    for (let i = 0; i < 40; i++) {
      act(() => emitInteractive({ kind: "output", stream: "stdout", text: "x".repeat(65_536), run_id: id }));
    }
    const lines = result.current.tabs[0].lines;
    const longest = Math.max(...lines.map((l) => l.length));
    expect(longest).toBeLessThanOrEqual(4096 + 20);
    expect(lines[lines.length - 1]).toContain("[line cut]");
    // the program's next line is shown normally
    act(() => emitInteractive({ kind: "output", stream: "stdout", text: "\nnext\n", run_id: id }));
    expect(result.current.tabs[0].lines.slice(-1)[0]).toBe("next");
    unmount();
  });

  it("does not keep the lines of a stderr flood: the scratch buffer of a Python run stays one line long", () => {
    const { result, unmount } = mount(python);
    const id = result.current.tabs[0].id;
    const batch = "an error line a program printed in a loop\n".repeat(1500);
    const started = performance.now();
    for (let i = 0; i < 100; i++) {
      act(() => emitInteractive({ kind: "output", stream: "stderr", text: batch, run_id: id }));
    }
    expect(performance.now() - started).toBeLessThan(10_000);
    const lines = result.current.tabs[0].lines;
    expect(lines.length).toBeLessThanOrEqual(2000);
    expect(lines.slice(-1)[0]).toBe("an error line a program printed in a loop");
    // a line split across events is still read whole
    act(() => emitInteractive({ kind: "output", stream: "stderr", text: "half a li", run_id: id }));
    act(() => emitInteractive({ kind: "output", stream: "stderr", text: "ne\n", run_id: id }));
    expect(result.current.tabs[0].lines.slice(-1)[0]).toBe("half a line");
    // the exit adds its line and a debugger-less program ends cleanly
    act(() =>
      emitInteractive({ kind: "exit", success: false, code: -1, stdout: "", stderr: "", timed_out: true, run_id: id }),
    );
    expect(result.current.tabs[0].lines.slice(-2)[0]).toBe("[stopped at the time limit]");
    unmount();
  });

  it("shows the backend's truncation notice as an ordinary line", () => {
    const { result, unmount } = mount(python);
    const id = result.current.tabs[0].id;
    act(() => emitInteractive({ kind: "output", stream: "stdout", text: "some output\n", run_id: id }));
    act(() =>
      emitInteractive({
        kind: "output",
        stream: "stderr",
        text: "\n[output truncated, 98765 bytes not shown]\n",
        run_id: id,
      }),
    );
    const lines = result.current.tabs[0].lines;
    expect(lines).toContain("[output truncated, 98765 bytes not shown]");
    unmount();
  });
});
