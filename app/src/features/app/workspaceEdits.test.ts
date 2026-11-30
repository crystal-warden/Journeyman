import { describe, it, expect, vi, beforeEach } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

// The hook reads `window.__TAURI_INTERNALS__` when its module loads, so the window exists before the import below.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const win = { __TAURI_INTERNALS__: {}, HTMLElement: class {}, HTMLIFrameElement: class {} };
(globalThis as unknown as { window: unknown }).window = win;
const g = globalThis as unknown as Record<string, unknown>;
g.HTMLElement ??= win.HTMLElement;
g.HTMLIFrameElement ??= win.HTMLIFrameElement;

const mockInvoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => mockInvoke(...args) }));

const { useAppWorkspaceFiles } = await import("./useAppWorkspaceFiles");
const { useUiStore } = await import("../../store/uiStore");
const failures = await import("./workspaceSaveFailures");

type Hook = ReturnType<typeof useAppWorkspaceFiles>;

function mount(): { current: Hook } {
  const result = { current: null as unknown as Hook };
  function TestComp() {
    result.current = useAppWorkspaceFiles({ toolchain: null, packId: "p", emitObserved: async () => {} });
    return null;
  }
  const container = {
    nodeType: 1,
    tagName: "DIV",
    nodeName: "DIV",
    childNodes: [],
    ownerDocument: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    appendChild: () => {},
    removeChild: () => {},
  };
  act(() => createRoot(container as unknown as HTMLElement).render(React.createElement(TestComp)));
  return result;
}

describe("workspace edits are never lost", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue(undefined);
    useUiStore.setState({ codeBuffers: {}, workspaceFiles: ["a.py"] });
  });

  it("a refresh drops a file read that the learner typed past while it was pending", async () => {
    const ws = mount();
    useUiStore.getState().updateCode("a.py", "old");
    ws.current.savedRef.current["a.py"] = "old";
    let release: (text: string) => void = () => {};
    const disk = new Promise<string>((r) => {
      release = r;
    });
    let readStarted: () => void = () => {};
    const reading = new Promise<void>((r) => {
      readStarted = r;
    });
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_workspace_files") return ["a.py"];
      if (cmd === "read_workspace_file") {
        readStarted();
        return disk;
      }
      return undefined;
    });
    const refreshed = ws.current.refreshWorkspaceFiles();
    await reading;
    useUiStore.getState().updateCode("a.py", "typed during the read");
    release("old");
    await act(async () => {
      await refreshed;
    });
    expect(useUiStore.getState().codeBuffers["a.py"]).toBe("typed during the read");
  });

  it("leaving the workspace writes edits still waiting for auto-save before clearing them", async () => {
    const ws = mount();
    ws.current.savedRef.current["a.py"] = "old";
    useUiStore.getState().updateCode("a.py", "edited, not yet saved");
    await act(async () => {
      await ws.current.leaveWorkspace();
    });
    expect(mockInvoke).toHaveBeenCalledWith("write_workspace_file", {
      relativePath: "a.py",
      content: "edited, not yet saved",
    });
    expect(useUiStore.getState().workspaceFiles).toEqual([]);
  });
});

describe("a save that fails is said, and the text stays", () => {
  const FULL = "a.py was not saved: the disk is full. Free some space and save again. The copy on disk is unchanged.";

  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue(undefined);
    failures.clearAllSaveFailures();
    useUiStore.setState({ codeBuffers: {}, workspaceFiles: ["a.py"] });
  });

  /** Every command works except the file write, which fails the way a full disk does. */
  const writeFails = (error: unknown) =>
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === "write_workspace_file") throw error;
      return undefined;
    });

  it("keeps the edit, keeps the file marked unsaved, and reports why", async () => {
    const ws = mount();
    ws.current.savedRef.current["a.py"] = "old";
    useUiStore.getState().updateCode("a.py", "new work");
    writeFails(FULL);
    await act(async () => {
      await ws.current.saveDirtyFiles();
    });
    expect(useUiStore.getState().codeBuffers["a.py"]).toBe("new work");
    expect(ws.current.savedRef.current["a.py"]).toBe("old"); // still diverges from disk: still unsaved
    expect(failures.saveFailures()).toEqual([{ path: "a.py", message: FULL }]);
  });

  it("reports an error the backend did not word, naming the file", async () => {
    const ws = mount();
    ws.current.savedRef.current["a.py"] = "old";
    useUiStore.getState().updateCode("a.py", "new work");
    writeFails(new Error("boom"));
    await act(async () => {
      await ws.current.saveDirtyFiles();
    });
    expect(failures.saveFailures()[0].message).toBe("a.py was not saved: boom. The copy on disk is unchanged.");
  });

  it("clears the report once the file is written, by the notice's Try again", async () => {
    const ws = mount();
    ws.current.savedRef.current["a.py"] = "old";
    useUiStore.getState().updateCode("a.py", "new work");
    writeFails(FULL);
    await act(async () => {
      await ws.current.saveDirtyFiles();
    });
    expect(failures.saveFailures()).toHaveLength(1);
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue(undefined);
    await act(async () => {
      failures.retrySaves();
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(mockInvoke).toHaveBeenLastCalledWith("write_workspace_file", { relativePath: "a.py", content: "new work" });
    expect(failures.saveFailures()).toEqual([]);
    expect(ws.current.savedRef.current["a.py"]).toBe("new work");
  });
});

describe("tabs follow the lesson", () => {
  function mountLesson(props: { lessonId: string; lessonFiles?: ReadonlySet<string> }) {
    const result = { current: null as unknown as Hook };
    let setProps: (p: { lessonId: string; lessonFiles?: ReadonlySet<string> }) => void = () => {};
    function TestComp() {
      const [p, set] = React.useState(props);
      setProps = set;
      result.current = useAppWorkspaceFiles({ toolchain: null, packId: "p", emitObserved: async () => {}, ...p });
      return null;
    }
    const container = {
      nodeType: 1,
      tagName: "DIV",
      nodeName: "DIV",
      childNodes: [],
      ownerDocument: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      appendChild: () => {},
      removeChild: () => {},
    };
    act(() => createRoot(container as unknown as HTMLElement).render(React.createElement(TestComp)));
    return { result, change: (p: { lessonId: string; lessonFiles?: ReadonlySet<string> }) => act(() => setProps(p)) };
  }

  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue("");
    useUiStore.setState({ codeBuffers: {}, workspaceFiles: ["a.py", "b.py", "c.py"] });
  });

  it("closes the previous lesson's untouched tabs, keeps an edited one and the new lesson's files", async () => {
    const t = mountLesson({ lessonId: "one" });
    await act(async () => {
      t.result.current.openFile("a.py");
      t.result.current.openFile("b.py");
      t.result.current.openFile("c.py");
    });
    await act(async () => {});
    useUiStore.getState().updateCode("b.py", "I wrote this");
    await act(async () => {
      t.result.current.setActiveFile("b.py");
    });
    await act(async () => {});
    t.change({ lessonId: "two", lessonFiles: new Set(["c.py"]) });
    expect(t.result.current.openFiles).toEqual(["b.py", "c.py"]);
    expect(t.result.current.activeFile).toBe("b.py");
  });

  it("moves the file on screen to a tab that stays when its own tab closes", async () => {
    const t = mountLesson({ lessonId: "one" });
    await act(async () => {
      t.result.current.openFile("a.py");
      t.result.current.openFile("c.py");
    });
    await act(async () => {});
    t.change({ lessonId: "two", lessonFiles: new Set(["c.py"]) });
    // the active file was c.py, which stays
    expect(t.result.current.openFiles).toEqual(["c.py"]);
    expect(t.result.current.activeFile).toBe("c.py");
  });
});
