import { describe, it, expect, vi, beforeEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const win = { __TAURI_INTERNALS__: {}, HTMLElement: class {}, HTMLIFrameElement: class {} };
(globalThis as unknown as { window: unknown }).window = win;
if (typeof globalThis.HTMLElement === "undefined")
  globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
if (typeof globalThis.HTMLIFrameElement === "undefined") {
  globalThis.HTMLIFrameElement = win.HTMLIFrameElement as unknown as typeof HTMLIFrameElement;
}

const mockListeners = new Map<string, Array<(event: { payload: unknown }) => void>>();
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((event: string, cb: (e: { payload: unknown }) => void) => {
    const list = mockListeners.get(event) ?? [];
    mockListeners.set(event, list);
    list.push(cb);
    return Promise.resolve(() => list.splice(list.indexOf(cb), 1));
  }),
}));

const { useAppDebugger } = await import("./useAppDebugger");
const { useUiStore } = await import("../../store/uiStore");
const { DebugPanel } = await import("../debugger/DebugPanel");

function emit(event: string, payload: unknown) {
  act(() => {
    for (const cb of mockListeners.get(event) ?? []) cb({ payload });
  });
}

function renderDebugger() {
  const result = { current: null as unknown as ReturnType<typeof useAppDebugger> };
  function Probe() {
    result.current = useAppDebugger({
      toolchain: null,
      packId: null,
      saveActiveFile: async () => {},
      handleSelectLocation: () => {},
    });
    return null;
  }
  const container = {
    nodeType: 1,
    tagName: "DIV",
    nodeName: "DIV",
    addEventListener() {},
    removeEventListener() {},
    appendChild() {},
    removeChild() {},
    childNodes: [],
    ownerDocument: null,
  };
  const root = createRoot(container as unknown as HTMLElement);
  act(() => root.render(React.createElement(Probe)));
  return { result, unmount: () => act(() => root.unmount()) };
}

const flush = () =>
  act(async () => {
    await Promise.resolve();
  });

describe("the native debugger's program output", () => {
  beforeEach(() => {
    mockListeners.clear();
    useUiStore.setState({ debugOutput: "", debugExitCode: null, debugSessionActive: false });
  });

  it("collects what the program prints, and leaves lldb's own chatter out", async () => {
    const { result, unmount } = renderDebugger();
    await flush();
    emit("debug-output", { category: "console", text: "Launching: /tmp/jm_sandbox_launch\n" });
    emit("debug-output", { category: "stdout", text: "Received 3 pallets\n" });
    emit("debug-output", { category: "stderr", text: "warning: dock 4 is closed\n" });
    emit("debug-output", { category: "telemetry", text: "{}" });
    expect(result.current.debugOutput).toBe("Received 3 pallets\nwarning: dock 4 is closed\n");
    unmount();
  });

  it("keeps the panel open on the output when the program ends, saying how it ended", async () => {
    const { result, unmount } = renderDebugger();
    await flush();
    act(() => useUiStore.setState({ debugSessionActive: true }));
    emit("debug-output", { category: "stdout", text: "done\n" });
    emit("debug-exited", { exitCode: 3 });
    emit("debug-terminated", {});
    expect(result.current.debugSessionActive).toBe(true);
    expect(result.current.debugExitCode).toBe(3);
    unmount();
  });

  it("closes the panel as before when the program printed nothing", async () => {
    const { result, unmount } = renderDebugger();
    await flush();
    act(() => useUiStore.setState({ debugSessionActive: true }));
    emit("debug-exited", { exitCode: 0 });
    expect(result.current.debugSessionActive).toBe(false);
    unmount();
  });

  it("shows the output in the Debug panel, as a log a screen reader can read", () => {
    const noop = () => {};
    const html = renderToString(
      React.createElement(DebugPanel, {
        active: true,
        debugStopped: null,
        stackFrames: [],
        scopes: [],
        variables: [],
        selectedFrameId: null,
        onSelectFrame: noop,
        onContinue: noop,
        onStepOver: noop,
        onStepInto: noop,
        onStepOut: noop,
        onStop: noop,
        onExpandVariable: async () => [],
        output: "Received 3 pallets\n",
        exitCode: 3,
      }),
    );
    expect(html).toContain(">Output</h3>");
    expect(html).toMatch(/<pre[^>]*role="log"[^>]*>Received 3 pallets\n<\/pre>/);
    expect(html).toContain("The program ended with exit code 3.");
  });
});
