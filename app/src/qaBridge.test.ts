import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  initQaBridge,
  resetQaBridgeForTesting,
  buildSnapshot,
  safeSnapshot,
  performAction,
  type QaBridgeContext,
} from "./qaBridge";
import { clip, wellFormed } from "./utils/clip";
import { useLocalPage } from "./features/browser/localPage";

if (typeof globalThis.KeyboardEvent === "undefined") {
  globalThis.KeyboardEvent = class KeyboardEvent extends Event {
    key: string;
    ctrlKey: boolean;
    constructor(type: string, init?: { key?: string; ctrlKey?: boolean; bubbles?: boolean }) {
      super(type, init);
      this.key = init?.key ?? "";
      this.ctrlKey = init?.ctrlKey ?? false;
    }
  } as unknown as typeof KeyboardEvent;
}

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockImplementation((cmd: string) => {
    if (cmd === "qa_bridge_is_active") {
      return Promise.resolve(true);
    }
    return Promise.resolve(null);
  }),
}));

const mockListen = vi.fn().mockResolvedValue(() => undefined);
vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => mockListen(...args),
}));

describe("initQaBridge — frontend bridge initialization", () => {
  beforeEach(() => {
    resetQaBridgeForTesting();
    mockListen.mockClear();
  });

  it("registers only one listener when called several times concurrently", async () => {
    const ctx1 = { activePackId: "pack-1" } as unknown as QaBridgeContext;
    const ctx2 = { activePackId: "pack-2" } as unknown as QaBridgeContext;
    const ctx3 = { activePackId: "pack-3" } as unknown as QaBridgeContext;

    const p1 = initQaBridge(() => ctx1);
    const p2 = initQaBridge(() => ctx2);
    const p3 = initQaBridge(() => ctx3);

    await Promise.all([p1, p2, p3]);

    expect(mockListen).toHaveBeenCalledTimes(1);
    expect(mockListen).toHaveBeenCalledWith("qa-bridge:request", expect.any(Function));
  });
});

describe("QA Bridge — multi-tab snapshot and action routing", () => {
  it("buildSnapshot includes active tab terminal state and tabs list", () => {
    const ctx: QaBridgeContext = {
      activePackId: "rust-book",
      packVersion: "1.0",
      libraryOpen: false,
      lessonId: "ch01",
      pageId: "ch01",
      stepId: "step1",
      stepText: "Do something",
      terminalLines: ["active tab line 1", "active tab line 2"],
      terminalCwd: "projects/hello",
      openTabs: ["src/main.rs"],
      activeFile: "src/main.rs",
      activeFileContent: "fn main() {}",
      diagnostics: [],
      checkpoint: null,
      isTerminalRunning: false,
      executeTerminalCommand: vi.fn(),
      openLibrary: vi.fn(),
      selectPack: vi.fn(),
      openFile: vi.fn(),
      setBreakpoint: vi.fn(),
      terminalTabs: [
        {
          id: "term-1",
          title: "Terminal 1",
          lines: ["line 1", "line 2"],
          cwd: "",
          programRunning: false,
        },
        {
          id: "term-2",
          title: "Terminal 2",
          lines: ["server starting", "server running on :8080"],
          cwd: "projects/server",
          programRunning: true,
        },
      ],
      activeTabIndex: 1,
      isTabRunning: (idx) => idx === 2,
    };

    const snap = buildSnapshot(ctx);

    // Active tab's lines and cwd
    expect(snap.terminal.cwd).toBe("projects/hello");
    expect(snap.terminal.lines).toEqual(["active tab line 1", "active tab line 2"]);

    // Tabs array with 1-based index, running, and lastLines
    expect(snap.terminal.tabs).toEqual([
      { index: 1, running: false, lastLines: ["line 1", "line 2"] },
      { index: 2, running: true, lastLines: ["server starting", "server running on :8080"] },
    ]);
  });

  it("a file longer than the snapshot holds is marked as cut, with its full length", () => {
    const big = "x".repeat(250_000);
    const ctx: QaBridgeContext = {
      activePackId: "python",
      packVersion: "1.0",
      libraryOpen: false,
      lessonId: "lib-hashlib",
      pageId: "lib-hashlib",
      stepId: "brief",
      stepText: null,
      terminalLines: [],
      terminalCwd: "",
      openTabs: [],
      activeFile: "reports/events.log",
      activeFileContent: big,
      diagnostics: [],
      checkpoint: null,
      isTerminalRunning: false,
      executeTerminalCommand: vi.fn(),
      openLibrary: vi.fn(),
      selectPack: vi.fn(),
      openFile: vi.fn(),
      setBreakpoint: vi.fn(),
    };
    const snap = buildSnapshot(ctx);
    expect(snap.file_content_truncated).toBe(true);
    expect(snap.file_length).toBe(250_000);
    expect(snap.file_content?.length).toBe(200_000);
    expect(buildSnapshot({ ...ctx, activeFileContent: "short" }).file_content_truncated).toBe(false);
  });

  it("open_file returns only once the file is the active one and its text is loaded", async () => {
    const { useUiStore } = await import("./store/uiStore");
    useUiStore.setState({ codeBuffers: {} });
    resetQaBridgeForTesting();
    const ctx = {
      activeFile: "old.py",
      terminalCwd: "",
      terminalLines: [],
      executeTerminalCommand: vi.fn(),
    } as unknown as QaBridgeContext;
    ctx.openFile = () => {
      // the app takes its time (a slow render), as the floor VM did
      setTimeout(() => {
        ctx.activeFile = "new.py";
      }, 80);
      setTimeout(() => useUiStore.getState().updateCode("new.py", ""), 160);
    };
    const res = await performAction(ctx, { action: "open_file", path: "new.py" });
    expect(res.success).toBe(true);
    expect(ctx.activeFile).toBe("new.py");
    expect(useUiStore.getState().codeBuffers["new.py"]).toBe("");
  });

  it("browse opens a page on this computer in the Browser tab, and refuses any other", async () => {
    const ctx = { activeFile: "", terminalLines: [], executeTerminalCommand: vi.fn() } as unknown as QaBridgeContext;
    expect((await performAction(ctx, { action: "browse", url: "http://example.com/" })).success).toBe(false);
    expect((await performAction(ctx, { action: "browse", url: "http://127.0.0.1:7880/board" })).success).toBe(true);
    expect(useLocalPage.getState().url).toBe("http://127.0.0.1:7880/board");
  });

  it("a cut never splits an emoji, and a lone surrogate is replaced before the state is sent", () => {
    const text = "ab\u{1F9E0}cd"; // a, b, then the brain emoji as two UTF-16 units
    expect(clip(text, 3)).toBe("ab");
    expect(clip(text, 4)).toBe("ab\u{1F9E0}");
    expect(clip(text, 10)).toBe(text);
    expect(wellFormed("x\uD83Ey")).toBe("x\uFFFDy");
    expect(wellFormed("x\uDDE0y")).toBe("x\uFFFDy");
    expect(wellFormed(text)).toBe(text);
  });

  it("a snapshot that cannot be serialized is answered with its error, never left to time out", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const ctx: QaBridgeContext = {
      activePackId: "python",
      packVersion: "1.0",
      libraryOpen: false,
      lessonId: "lib-abc-protocol",
      pageId: "lib-abc-protocol",
      stepId: "brief",
      stepText: null,
      terminalLines: [],
      terminalCwd: "",
      openTabs: [],
      activeFile: "",
      activeFileContent: "",
      diagnostics: [],
      checkpoint: circular,
      isTerminalRunning: false,
      executeTerminalCommand: vi.fn(),
      openLibrary: vi.fn(),
      selectPack: vi.fn(),
      openFile: vi.fn(),
      setBreakpoint: vi.fn(),
    };
    const answer = safeSnapshot(ctx) as { error: string; lesson_id: string; step_id: string };
    expect(answer.error).toMatch(/^snapshot failed: /);
    expect(answer.lesson_id).toBe("lib-abc-protocol");
    expect(answer.step_id).toBe("brief");
  });

  it("buildSnapshot provides single-tab fallback if terminalTabs is not provided", () => {
    const ctx: QaBridgeContext = {
      activePackId: "rust-book",
      packVersion: "1.0",
      libraryOpen: false,
      lessonId: null,
      pageId: null,
      stepId: null,
      stepText: null,
      terminalLines: ["only line"],
      terminalCwd: "",
      openTabs: [],
      activeFile: "",
      activeFileContent: "",
      diagnostics: [],
      checkpoint: null,
      isTerminalRunning: true,
      executeTerminalCommand: vi.fn(),
      openLibrary: vi.fn(),
      selectPack: vi.fn(),
      openFile: vi.fn(),
      setBreakpoint: vi.fn(),
    };

    const snap = buildSnapshot(ctx);
    expect(snap.terminal.tabs).toEqual([{ index: 1, running: true, lastLines: ["only line"] }]);
  });

  // `python -m unittest` is a batch run: the terminal returns all its output at once, and the tab is never "running" (a
  // program the learner can type to). A driver that treated "not running" as "done" read the terminal before the summary
  // was in it (seen on a slow virtual machine, 2026-11-06). A tab with a command in flight reports running, and the terminal action
  // waits for it.
  it("a tab with a batch command in flight reports running, and the terminal action waits for the command to finish", async () => {
    let inFlight = true;
    setTimeout(() => {
      inFlight = false;
    }, 250);
    const ctx: QaBridgeContext = {
      activePackId: null,
      packVersion: null,
      libraryOpen: false,
      lessonId: null,
      pageId: null,
      stepId: null,
      stepText: null,
      terminalLines: [],
      terminalCwd: "",
      openTabs: [],
      activeFile: "",
      activeFileContent: "",
      diagnostics: [],
      checkpoint: null,
      isTerminalRunning: false,
      executeTerminalCommand: vi.fn(),
      openLibrary: vi.fn(),
      selectPack: vi.fn(),
      openFile: vi.fn(),
      setBreakpoint: vi.fn(),
      terminalTabs: [{ id: "term-1", title: "Terminal 1", lines: [], programRunning: false, busy: true }],
      activeTabIndex: 1,
      isTabRunning: () => inFlight,
    };
    expect(buildSnapshot(ctx).terminal.tabs[0].running).toBe(true);
    expect(
      buildSnapshot({
        ...ctx,
        terminalTabs: [{ id: "term-1", title: "Terminal 1", lines: [], programRunning: false, busy: false }],
      }).terminal.tabs[0].running,
    ).toBe(false);

    const started = Date.now();
    const res = await performAction(ctx, { action: "terminal", command: "python -m unittest" });
    expect(res).toMatchObject({ idle: true, success: true });
    expect(Date.now() - started).toBeGreaterThanOrEqual(240);
  });

  it("terminal action forwards optional tab index and defaults when omitted", async () => {
    const executeCmd = vi.fn();
    const ctx: QaBridgeContext = {
      activePackId: null,
      packVersion: null,
      libraryOpen: false,
      lessonId: null,
      pageId: null,
      stepId: null,
      stepText: null,
      terminalLines: [],
      terminalCwd: "",
      openTabs: [],
      activeFile: "",
      activeFileContent: "",
      diagnostics: [],
      checkpoint: null,
      isTerminalRunning: false,
      executeTerminalCommand: executeCmd,
      openLibrary: vi.fn(),
      selectPack: vi.fn(),
      openFile: vi.fn(),
      setBreakpoint: vi.fn(),
      activeTabIndex: 1,
      isTabRunning: () => false,
    };

    // With tab specified
    const res1 = await performAction(ctx, { action: "terminal", command: "cargo check", tab: 2 });
    expect(res1.success).toBe(true);
    expect(executeCmd).toHaveBeenCalledWith("cargo check", 2);

    // Without tab specified (backwards compatible)
    const res2 = await performAction(ctx, { action: "terminal", command: "cargo run" });
    expect(res2.success).toBe(true);
    expect(executeCmd).toHaveBeenCalledWith("cargo run", undefined);
  });

  it("type and key actions on terminal-input target specified tab", async () => {
    const originalDoc = globalThis.document;

    const tab1Input = {
      value: "",
      dispatchEvent: vi.fn(),
    };
    const tab2Input = {
      value: "",
      dispatchEvent: vi.fn(),
    };

    globalThis.document = {
      querySelector: (selector: string) => {
        if (selector === '[data-qa="terminal-input"][data-tab="2"]') return tab2Input;
        if (selector === '[data-qa="terminal-input"][data-tab="1"]') return tab1Input;
        if (selector === '[data-qa="terminal-input"]') return tab1Input;
        return null;
      },
      querySelectorAll: () => [],
      body: { innerText: "" },
    } as unknown as Document;

    const ctx: QaBridgeContext = {
      activePackId: null,
      packVersion: null,
      libraryOpen: false,
      lessonId: null,
      pageId: null,
      stepId: null,
      stepText: null,
      terminalLines: [],
      terminalCwd: "",
      openTabs: [],
      activeFile: "",
      activeFileContent: "",
      diagnostics: [],
      checkpoint: null,
      isTerminalRunning: false,
      executeTerminalCommand: vi.fn(),
      openLibrary: vi.fn(),
      selectPack: vi.fn(),
      openFile: vi.fn(),
      setBreakpoint: vi.fn(),
      activeTabIndex: 1,
      isTabRunning: () => false,
    };

    // Key on tab 2
    const keyRes = await performAction(ctx, {
      action: "key",
      id: "terminal-input",
      key: "c",
      ctrl: true,
      tab: 2,
    });
    expect(keyRes.success).toBe(true);
    expect(tab2Input.dispatchEvent).toHaveBeenCalled();
    expect(tab1Input.dispatchEvent).not.toHaveBeenCalled();

    tab2Input.dispatchEvent.mockClear();

    // Key without tab defaults to active tab (1)
    const keyDefault = await performAction(ctx, {
      action: "key",
      id: "terminal-input",
      key: "Enter",
    });
    expect(keyDefault.success).toBe(true);
    expect(tab1Input.dispatchEvent).toHaveBeenCalled();
    expect(tab2Input.dispatchEvent).not.toHaveBeenCalled();

    globalThis.document = originalDoc;
  });
});
