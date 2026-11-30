import { describe, it, expect, beforeEach } from "vitest";
import { useUiStore } from "../store/uiStore";
import { toolchainFrom } from "../flows/toolchain";
import { RUST_TOOLCHAIN_FIXTURE } from "../flows/__fixtures__/rustToolchain";

describe("Debugger Frontend State & Toolchain Integration", () => {
  beforeEach(() => {
    useUiStore.getState().clearBreakpoints();
    useUiStore.getState().setDebugSessionActive(false);
    useUiStore.getState().setDebugStopped(null);
  });

  it("a Rust declaration carries the lldb-dap debugger", () => {
    expect(RUST_TOOLCHAIN_FIXTURE.debugger).toBe("lldb-dap");
    const tc = toolchainFrom(RUST_TOOLCHAIN_FIXTURE);
    expect(tc?.debugger).toBe("lldb-dap");
  });

  it("toggles file breakpoints cleanly in uiStore", () => {
    const store = useUiStore.getState();
    expect(store.breakpoints["src/main.rs"] || []).toEqual([]);

    store.toggleBreakpoint("src/main.rs", 10);
    expect(useUiStore.getState().breakpoints["src/main.rs"]).toEqual([10]);

    store.toggleBreakpoint("src/main.rs", 5);
    expect(useUiStore.getState().breakpoints["src/main.rs"]).toEqual([5, 10]);

    store.toggleBreakpoint("src/main.rs", 10);
    expect(useUiStore.getState().breakpoints["src/main.rs"]).toEqual([5]);
  });

  it("manages debug session lifecycle and stopped state", () => {
    const store = useUiStore.getState();
    expect(store.debugSessionActive).toBe(false);

    store.setDebugSessionActive(true);
    expect(useUiStore.getState().debugSessionActive).toBe(true);

    store.setDebugStopped({
      thread_id: 1,
      reason: "breakpoint",
      file: "src/main.rs",
      line: 7,
    });

    const currentStopped = useUiStore.getState().debugStopped;
    expect(currentStopped?.reason).toBe("breakpoint");
    expect(currentStopped?.line).toBe(7);
  });
});
