import { create } from "zustand";

// Neutral by default: the editor's files come from the ACTIVE pack's workspace scaffold, mirrored
// from disk after `init_workspace`. No pack (or a reading-only pack) means an empty workspace — the
// shell bakes in no language. In the browser preview there is no backend to scaffold, so the editor
// stays empty there too, which is the honest state (nothing to compile without the native runner).
const DEFAULT_FILES: Record<string, string> = {};

export interface StackFrameInfo {
  id: number;
  name: string;
  file?: string;
  line?: number;
  column?: number;
}

export interface ScopeInfo {
  name: string;
  variables_reference: number;
}

export interface VariableInfo {
  name: string;
  value: string;
  type?: string;
  variables_reference: number;
}

export interface DebuggerInfo {
  available: boolean;
  lldb_dap_path?: string;
  message?: string;
}

export interface FileBreakpoints {
  path: string;
  lines: number[];
}

/** One `debug-output` event of the native (lldb) debugger: what the program, or the debugger, printed. */
export interface DebugOutputPayload {
  /** The Debug Adapter Protocol category: `stdout` and `stderr` are the program's, `console` and `telemetry` lldb's. */
  category: string;
  text: string;
}

/** The most of a debugged program's output the Debug panel keeps: the end of it, as a terminal would. */
export const DEBUG_OUTPUT_CAP = 64 * 1024;

export interface DebugStoppedPayload {
  thread_id: number;
  reason: string;
  description?: string;
  file?: string;
  line?: number;
}

interface UiState {
  // Caret / Cursor
  cursorLine: number;
  cursorCol: number;
  setCursor: (line: number, col: number) => void;

  // Layout Resizing
  isDragging: "col1" | "col3" | "ide" | null;
  col1Width: number;
  col3Width: number;
  ideHeight: number;
  startCol1Drag: () => void;
  startCol3Drag: () => void;
  startIdeDrag: () => void;
  stopDrag: () => void;
  updateLayout: (col1?: number, col3?: number, ide?: number) => void;
  resetLayout: () => void;

  // Editor Code Buffer
  codeBuffers: Record<string, string>;
  updateCode: (fileName: string, code: string) => void;
  resetCode: () => void;

  /**
   * The learner-visible workspace files — the file tree's truth. In the shell this mirrors the
   * REAL workspace directory (list_workspace_files); the browser preview shows the defaults.
   */
  workspaceFiles: string[];
  setWorkspaceFiles: (files: string[]) => void;

  // Debugger State
  breakpoints: Record<string, number[]>;
  toggleBreakpoint: (file: string, line: number) => void;
  /** What a screen reader hears after a breakpoint is toggled from the keyboard (IdePanel's status region). */
  breakpointNotice: string;
  setBreakpointNotice: (text: string) => void;
  setFileBreakpoints: (file: string, lines: number[]) => void;
  clearBreakpoints: (file?: string) => void;

  debugSessionActive: boolean;
  setDebugSessionActive: (active: boolean) => void;

  debugStopped: DebugStoppedPayload | null;
  setDebugStopped: (stopped: DebugStoppedPayload | null) => void;

  stackFrames: StackFrameInfo[];
  setStackFrames: (frames: StackFrameInfo[]) => void;

  scopes: ScopeInfo[];
  setScopes: (scopes: ScopeInfo[]) => void;

  variables: VariableInfo[];
  setVariables: (vars: VariableInfo[]) => void;

  selectedFrameId: number | null;
  setSelectedFrameId: (id: number | null) => void;

  cltMessage: string | null;
  setCltMessage: (msg: string | null) => void;

  /** What the program being debugged has printed this session (the native debugger; Python's prints in the terminal). */
  debugOutput: string;
  appendDebugOutput: (text: string) => void;
  clearDebugOutput: () => void;
  /** The exit code of a debugged program that ended with output still to read; null while it runs, or with none. */
  debugExitCode: number | null;
  setDebugExitCode: (code: number | null) => void;
}

export const useUiStore = create<UiState>((set) => ({
  // Cursor defaults
  cursorLine: 1,
  cursorCol: 1,
  setCursor: (line, col) => set({ cursorLine: line, cursorCol: col }),

  // Layout defaults
  isDragging: null,
  col1Width: 25,
  col3Width: 30,
  ideHeight: 60,

  startCol1Drag: () => set({ isDragging: "col1" }),
  startCol3Drag: () => set({ isDragging: "col3" }),
  startIdeDrag: () => set({ isDragging: "ide" }),
  stopDrag: () => set({ isDragging: null }),

  updateLayout: (col1, col3, ide) =>
    set(() => {
      const updates: Partial<UiState> = {};
      if (col1 !== undefined) updates.col1Width = Math.max(15, Math.min(50, col1));
      if (col3 !== undefined) updates.col3Width = Math.max(15, Math.min(50, col3));
      if (ide !== undefined) updates.ideHeight = Math.max(15, Math.min(85, ide));
      return updates;
    }),

  resetLayout: () => set({ col1Width: 25, col3Width: 30, ideHeight: 60 }),

  // Code buffer defaults
  codeBuffers: DEFAULT_FILES,
  updateCode: (fileName, code) =>
    set((state) => ({
      codeBuffers: { ...state.codeBuffers, [fileName]: code },
    })),
  resetCode: () => set({ codeBuffers: DEFAULT_FILES }),

  workspaceFiles: Object.keys(DEFAULT_FILES).sort(),
  setWorkspaceFiles: (files) => set({ workspaceFiles: [...files].sort() }),

  // Debugger
  breakpoints: {},
  breakpointNotice: "",
  setBreakpointNotice: (text) => set({ breakpointNotice: text }),
  toggleBreakpoint: (file, line) =>
    set((state) => {
      const current = state.breakpoints[file] || [];
      const exists = current.includes(line);
      const next = exists ? current.filter((l) => l !== line) : [...current, line].sort((a, b) => a - b);
      return { breakpoints: { ...state.breakpoints, [file]: next } };
    }),
  setFileBreakpoints: (file, lines) =>
    set((state) => ({
      breakpoints: { ...state.breakpoints, [file]: [...lines].sort((a, b) => a - b) },
    })),
  clearBreakpoints: (file) =>
    set((state) => {
      if (!file) return { breakpoints: {} };
      const next = { ...state.breakpoints };
      delete next[file];
      return { breakpoints: next };
    }),

  debugSessionActive: false,
  setDebugSessionActive: (active) => set({ debugSessionActive: active }),

  debugStopped: null,
  setDebugStopped: (stopped) => set({ debugStopped: stopped }),

  stackFrames: [],
  setStackFrames: (frames) => set({ stackFrames: frames }),

  scopes: [],
  setScopes: (scopes) => set({ scopes: scopes }),

  variables: [],
  setVariables: (vars) => set({ variables: vars }),

  selectedFrameId: null,
  setSelectedFrameId: (id) => set({ selectedFrameId: id }),

  cltMessage: null,
  setCltMessage: (msg) => set({ cltMessage: msg }),

  debugOutput: "",
  appendDebugOutput: (text) =>
    set((s) => {
      const next = s.debugOutput + text;
      return { debugOutput: next.length > DEBUG_OUTPUT_CAP ? next.slice(next.length - DEBUG_OUTPUT_CAP) : next };
    }),
  clearDebugOutput: () => set({ debugOutput: "", debugExitCode: null }),
  debugExitCode: null,
  setDebugExitCode: (code) => set({ debugExitCode: code }),
}));

export { DEFAULT_FILES };
