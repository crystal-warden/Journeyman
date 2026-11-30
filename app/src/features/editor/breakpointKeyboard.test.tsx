// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { mount } from "../../a11y/axeRender";
import { IdePanel } from "./IdePanel";
import { activeEditorView, toggleBreakpointAtCursor } from "./editorCommands";
import { useUiStore } from "../../store/uiStore";
import { MENU_TABLE, acceleratorFor, dispatchMenuAction, menuActions } from "../../menu/menuTable";
import { formatAccelerator, shortcutGroups } from "../../menu/shortcuts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const FILE = "totals.py";
const CODE = "a = 1\nb = 2\nc = 3\n";

const panel = (
  <IdePanel
    activeFile={FILE}
    openFiles={[FILE]}
    onSelectFile={() => {}}
    onCloseFile={() => {}}
    onCommitToRecord={async () => ({ manifestHash: "", compile: "" })}
    saveState="clean"
    theme="dark"
  />
);
const status = (c: HTMLElement) => [...c.querySelectorAll('[role="status"]')].map((e) => e.textContent).join("|");

/** Put the editor's cursor at the start of a 1-based line. */
const cursorTo = (line: number) =>
  act(async () => {
    const view = activeEditorView()!;
    view.dispatch({ selection: { anchor: view.state.doc.line(line).from } });
  });

beforeEach(() => {
  useUiStore.setState({ breakpoints: {}, breakpointNotice: "", codeBuffers: { [FILE]: CODE } });
});
afterEach(() => {
  document.body.innerHTML = "";
});

describe("toggling a breakpoint from the keyboard", () => {
  it("sets and removes one on the cursor's line and says so in the editor's status region", async () => {
    const m = await mount(panel);
    await cursorTo(2);
    await act(async () => {
      toggleBreakpointAtCursor(FILE);
    });
    expect(useUiStore.getState().breakpoints[FILE]).toEqual([2]);
    expect(status(m.container)).toContain("Breakpoint set on line 2");
    await cursorTo(3);
    await act(async () => {
      toggleBreakpointAtCursor(FILE);
    });
    expect(useUiStore.getState().breakpoints[FILE]).toEqual([2, 3]);
    expect(status(m.container)).toContain("Breakpoint set on line 3");
    await act(async () => {
      toggleBreakpointAtCursor(FILE);
    });
    expect(useUiStore.getState().breakpoints[FILE]).toEqual([2]);
    expect(status(m.container)).toContain("Breakpoint removed from line 3");
    await m.unmount();
  });

  it("gives the debug session the same breakpoints a gutter click gives it", async () => {
    // The gutter calls the store's toggleBreakpoint(file, line), and a session starts from the store's breakpoints.
    const m = await mount(panel);
    await cursorTo(2);
    await act(async () => {
      toggleBreakpointAtCursor(FILE);
    });
    const byKeyboard = useUiStore.getState().breakpoints;
    useUiStore.setState({ breakpoints: {} });
    useUiStore.getState().toggleBreakpoint(FILE, 2);
    expect(byKeyboard).toEqual(useUiStore.getState().breakpoints);
    // A gutter click on the same line then removes what the keyboard set.
    await act(async () => {
      toggleBreakpointAtCursor(FILE);
    });
    useUiStore.getState().toggleBreakpoint(FILE, 2);
    expect(useUiStore.getState().breakpoints[FILE]).toEqual([2]);
    await m.unmount();
  });

  it("does nothing, and says nothing, with no editor in the window", () => {
    expect(toggleBreakpointAtCursor(FILE)).toBeNull();
    expect(useUiStore.getState().breakpoints).toEqual({});
    expect(useUiStore.getState().breakpointNotice).toBe("");
  });
});

describe("the Run menu's Toggle Breakpoint item", () => {
  const item = menuActions().find((a) => a.id === "run.toggleBreakpoint")!;

  it("is in the Run menu with F9, and Command-Shift-B on a Mac where F9 belongs to the system", () => {
    expect(item.path).toBe("Run");
    expect(acceleratorFor(item.accelerator!, "other")).toBe("F9");
    expect(formatAccelerator(item.accelerator!, "mac")).toBe("⇧⌘B");
  });

  it("clashes with no other accelerator, on either platform", () => {
    for (const platform of ["mac", "other"] as const) {
      const keys = menuActions()
        .filter((a) => a.accelerator)
        .map((a) => acceleratorFor(a.accelerator!, platform).toLowerCase());
      const own = acceleratorFor(item.accelerator!, platform).toLowerCase();
      expect(keys.filter((k) => k === own)).toHaveLength(1);
      expect(
        MENU_TABLE.webviewShortcuts.map((s) => acceleratorFor(s.accelerator, platform).toLowerCase()),
      ).not.toContain(own);
    }
  });

  it("is listed in Help > Keyboard Shortcuts", () => {
    const run = shortcutGroups("other").find((g) => g.title === "Run")!;
    expect(run.rows).toContainEqual({ label: "Toggle Breakpoint on This Line", keys: "F9" });
  });

  it("toggles the cursor's line when the shortcut's menu action is dispatched", async () => {
    const m = await mount(panel);
    await cursorTo(1);
    await act(async () => {
      dispatchMenuAction("run.toggleBreakpoint", {
        "run.toggleBreakpoint": () => {
          toggleBreakpointAtCursor(FILE);
        },
      });
    });
    expect(useUiStore.getState().breakpoints[FILE]).toEqual([1]);
    expect(status(m.container)).toContain("Breakpoint set on line 1");
    await m.unmount();
  });
});
