// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { mount, violations } from "../../a11y/axeRender";
import { BreakpointsPanel, type DebugBreakpoints } from "./DebugPanel";
import { usePythonDebugPanelProps } from "./usePythonDebugger";
import { useUiStore } from "../../store/uiStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const list = [
  { file: "step.py", line: 10, condition: "n > 3" },
  { file: "qdesk/step.py", line: 10 },
];
const bps = (): DebugBreakpoints => ({ list, onCondition: vi.fn(), onRemove: vi.fn() });

describe("the Breakpoints list while no program is being debugged", () => {
  it("shows each breakpoint with its whole file path and line, so two files named alike are told apart", async () => {
    const m = await mount(<BreakpointsPanel breakpoints={bps()} />);
    const where = [...m.container.querySelectorAll(".debug-breakpoint-where")].map((e) => e.textContent);
    expect(where).toEqual(["step.py:10", "qdesk/step.py:10"]);
    await m.unmount();
  });

  it("says the debugger is not running, so the idle list is not mistaken for a session left open after Stop", async () => {
    const m = await mount(<BreakpointsPanel breakpoints={bps()} />);
    expect(m.container.querySelector('[data-qa="debug-idle"]')!.textContent).toContain("The debugger is not running.");
    expect(m.container.querySelector('[aria-label="Debugger"]')).toBeNull();
    await m.unmount();
  });

  it("names each condition box by its file and line", async () => {
    const m = await mount(<BreakpointsPanel breakpoints={bps()} />);
    const names = [...m.container.querySelectorAll("input")].map((i) => i.getAttribute("aria-label"));
    expect(names).toEqual([
      "Condition for the breakpoint at step.py line 10",
      "Condition for the breakpoint at qdesk/step.py line 10",
    ]);
    expect(new Set(names).size).toBe(names.length);
    await m.unmount();
  });

  it("gives each condition box its own QA id, the first keeping the bare id the walker types into", async () => {
    const m = await mount(<BreakpointsPanel breakpoints={bps()} />);
    const ids = [...m.container.querySelectorAll("input")].map((i) => i.getAttribute("data-qa"));
    expect(ids).toEqual(["debug-breakpoint-condition", "debug-breakpoint-condition-qdesk/step.py-10"]);
    expect(new Set(ids).size).toBe(ids.length);
    await m.unmount();
  });

  it("lets a condition be set before a run", async () => {
    const b = bps();
    const m = await mount(<BreakpointsPanel breakpoints={b} />);
    const input = m.container.querySelectorAll("input")[1] as HTMLInputElement;
    await act(async () => {
      input.focus();
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input, "n == 2");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.blur();
    });
    expect(b.onCondition).toHaveBeenCalledWith("qdesk/step.py", 10, "n == 2");
    await m.unmount();
  });

  it("has no axe violations", async () => {
    const m = await mount(<BreakpointsPanel breakpoints={bps()} />);
    expect(await violations(m.container)).toEqual([]);
    await m.unmount();
  });
});

describe("the breakpoints the panel lists", () => {
  function Probe({ files }: { files: string[] }) {
    const p = usePythonDebugPanelProps(true, false, files);
    return <output>{JSON.stringify(p.breakpoints?.list.map((b) => `${b.file}:${b.line}`))}</output>;
  }

  it("leaves out a breakpoint in a file that is gone, without deleting it", async () => {
    useUiStore.setState({ breakpoints: { "step.py": [10], "scratch.py": [3] } });
    const m = await mount(<Probe files={["step.py"]} />);
    expect(m.container.querySelector("output")!.textContent).toBe('["step.py:10"]');
    expect(useUiStore.getState().breakpoints["scratch.py"]).toEqual([3]);
    await m.rerender(<Probe files={["step.py", "scratch.py"]} />);
    expect(m.container.querySelector("output")!.textContent).toBe('["step.py:10","scratch.py:3"]');
    await m.unmount();
  });
});
