import React, { useMemo, useState } from "react";
import { failMarkerText, useFailMarker } from "./failMarker";
import CodeMirror from "@uiw/react-codemirror";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import { oneDark } from "@codemirror/theme-one-dark";
import { highContrastEditor, lightTokenEditor } from "./highContrastEditor";
import { adviseOnUnsafe } from "../../safety/unsafeAdvisor";
import { useShallow } from "zustand/react/shallow";
import { useUiStore } from "../../store/uiStore";
import type { Diagnostic as ParsedDiagnostic } from "../../content/diagnostics";
import type { Checkpoint } from "../../content/checkpoints";
import { useEditorTabPosition } from "./useEditorTabPosition";
import { useIdeExtensions } from "./useIdeExtensions";
import { IdeTabsHeader } from "./IdeTabsHeader";
import { EDITOR_TABPANEL_ID, editorTabId } from "./editorTabs";
import { CommitBar } from "./CommitBar";
import { UnsafeAdvisorBar } from "./UnsafeAdvisorBar";
import { IdeStatusBar } from "./IdeStatusBar";

export interface IdePanelProps {
  activeFile: string;
  /** The ordered set of open files — one tab each. Always contains activeFile. */
  openFiles: string[];
  /** Switch the editor to an already-open file (clicking its tab). */
  onSelectFile: (path: string) => void;
  /** Focus or click interaction in the editor. */
  onFocusEditor?: () => void;
  /** Close a tab. The parent refuses to close the last one and re-homes the active file. */
  onCloseFile: (path: string) => void;
  /** Save state of the active file — drives the unsaved dot + a brief "Saved" confirmation. */
  saveState: "clean" | "dirty" | "saved";
  /**
   * Commit the workspace to the practice record. The app runs its own verification and puts the
   * result inside the chained entry; the resolved value is shown to the learner so the commit is
   * a visible fact ("compiled", "failed", "unverified"), never a silent write.
   */
  onCommitToRecord: (message: string) => Promise<{ manifestHash: string; compile: string }>;
  /**
   * Files the learner may read but not edit: the current lesson's acceptance tests and fixtures. They
   * are restored before every test run anyway; read-only makes that visible instead of surprising.
   */
  readOnlyPaths?: Set<string>;
  /** The app theme, so the editor's syntax colours track dark, light, high contrast, basalt, aurora, nightshade, pastel prism, tessera and nishiki. */
  theme: string;
  style?: React.CSSProperties;
  /** Structured compiler/panic diagnostics to underline in the editor. */
  diagnostics?: ParsedDiagnostic[];
  /** Location to reveal in the active editor (file, line, col). */
  revealTarget?: { file: string; line: number; column: number; id: number } | null;
  /** Active checkpoint for line highlight decoration. */
  checkpoint?: Checkpoint | null;
  /** Bumped by File > Commit Workspace to Practice Record: each new value opens the commit bar. */
  commitRequest?: number;
  /** The open pack brings a toolchain, so a learner can make a project in the terminal: the empty editor says so. */
  hasToolchain?: boolean;
}

// No file open. With no pack, or a pack without a toolchain, there is no coding environment, and the shell has no rust
// default to fall back on. With a toolchain the environment is there and only a file is missing: a reader of the Rust
// book makes projects with `cargo new` in the terminal, as the book says, and the editor says that rather than asking
// for a pack that is already open. The manifest names no scaffold command, so the words stay general across packs.
function EmptyIdePlaceholder({ style, hasToolchain }: { style?: React.CSSProperties; hasToolchain?: boolean }) {
  return (
    <div className="ide-container" style={style} aria-label="IDE Text Editor">
      <div
        role="note"
        style={{
          flex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          textAlign: "center",
          padding: "24px",
          color: "var(--text-secondary)",
          fontSize: "0.9rem",
          lineHeight: 1.6,
        }}
      >
        {hasToolchain ? (
          <span>
            No file is open.
            <br />
            Make a project in the terminal, as the reading says, or create a file in Files, then open it here.
          </span>
        ) : (
          <span>
            No editor workspace.
            <br />
            Load a content pack that brings a coding environment, or create a file in the directory to start one.
          </span>
        )}
      </div>
    </div>
  );
}

function GateFileNote() {
  return (
    <div className="editor-gate-note" role="note">
      Acceptance test from this lesson. It runs exactly as delivered and is restored before every test run, so make it
      pass by changing your code, not this file.
    </div>
  );
}

function CodeMirrorWrapper({
  isGateFile,
  loading,
  code,
  activeFile,
  updateCode,
  onFocusEditor,
  viewRef,
  onEditorUpdate,
  editorTheme,
  extensions,
  tabIndex,
}: {
  isGateFile: boolean;
  /** The file's text is still being read from disk. Typing now would replace it with the typed text alone. */
  loading: boolean;
  code: string;
  activeFile: string;
  updateCode: (file: string, val: string) => void;
  onFocusEditor?: () => void;
  viewRef: React.RefObject<EditorView | null>;
  onEditorUpdate: (vu: ViewUpdate) => void;
  /** One Dark, the light theme, or the token-driven editor the High Contrast, Basalt,, Aurora Aurora, Nightshade and Tessera themes share, or its light form for Nishiki
   *  (highContrastEditor.ts). */
  editorTheme: Extension | "light";
  extensions: Extension[];
  /** The place of the open file's tab: the editor is the one panel every file's tab controls. */
  tabIndex: number;
}) {
  return (
    <div
      className="editor-wrapper"
      onClick={onFocusEditor}
      onFocus={onFocusEditor}
      {...(tabIndex >= 0 ? { id: EDITOR_TABPANEL_ID, role: "tabpanel", "aria-labelledby": editorTabId(tabIndex) } : {})}
    >
      <CodeMirror
        readOnly={isGateFile || loading}
        editable={!isGateFile && !loading}
        value={code}
        onChange={(val) => {
          updateCode(activeFile, val);
          // An edit to the file a failed run blamed: its mark no longer holds.
          useFailMarker.getState().edited(activeFile);
        }}
        onFocus={onFocusEditor}
        onCreateEditor={(view) => (viewRef.current = view)}
        onUpdate={onEditorUpdate}
        theme={editorTheme}
        extensions={extensions}
        height="100%"
        style={{ height: "100%", fontSize: "0.85rem" }}
        basicSetup={{
          lineNumbers: true,
          highlightActiveLine: true,
          highlightActiveLineGutter: true,
          bracketMatching: true,
          closeBrackets: true,
          autocompletion: false,
          foldGutter: false,
        }}
      />
    </div>
  );
}

export function IdePanel(props: IdePanelProps) {
  const {
    activeFile,
    openFiles,
    onSelectFile,
    onFocusEditor,
    onCloseFile,
    saveState,
    onCommitToRecord,
    theme,
    style,
    readOnlyPaths,
    diagnostics,
    revealTarget,
    checkpoint,
    commitRequest = 0,
    hasToolchain,
  } = props;

  const isGateFile = readOnlyPaths?.has(activeFile) ?? false;
  const {
    cursorLine,
    cursorCol,
    codeBuffers,
    updateCode,
    breakpoints,
    toggleBreakpoint,
    debugStopped,
    breakpointNotice,
  } = useUiStore(
    useShallow((s) => ({
      cursorLine: s.cursorLine,
      cursorCol: s.cursorCol,
      codeBuffers: s.codeBuffers,
      updateCode: s.updateCode,
      breakpoints: s.breakpoints,
      toggleBreakpoint: s.toggleBreakpoint,
      debugStopped: s.debugStopped,
      breakpointNotice: s.breakpointNotice,
    })),
  );
  const [commitBarOpen, setCommitBarOpen] = useState(false);
  // A menu request opens the bar. Adjusted during render, React's pattern for state that follows a prop,
  // rather than in an effect that would render twice.
  const [seenCommitRequest, setSeenCommitRequest] = useState(commitRequest);
  if (commitRequest !== seenCommitRequest) {
    setSeenCommitRequest(commitRequest);
    setCommitBarOpen(true);
  }

  const code = codeBuffers[activeFile] || "";
  // A file just made the active one shows no text until it is read; the editor takes no typing until it has, so what
  // is typed can never land in a buffer that the read then replaces, or stand in for the file's own text.
  const loading =
    codeBuffers[activeFile] === undefined &&
    typeof window !== "undefined" &&
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;
  const { viewRef, onEditorUpdate } = useEditorTabPosition(activeFile, revealTarget);
  // Recomputed as the learner types. The scan is a single pass over a few hundred characters, so
  // there is nothing to debounce; memoised only so the list identity is stable across renders.
  const unsafeAdvice = useMemo(() => adviseOnUnsafe(code, "This file"), [code]);
  const editorTheme =
    theme === "high-contrast" ||
    theme === "basalt" ||
    theme === "aurora" ||
    theme === "nightshade" ||
    theme === "tessera"
      ? highContrastEditor
      : theme === "pastel-prism" || theme === "nishiki"
        ? lightTokenEditor
        : theme !== "light"
          ? oneDark
          : "light";

  const failMarker = useFailMarker((s) => s.marker);
  const extensions = useIdeExtensions({
    activeFile,
    diagnostics,
    checkpoint,
    breakpoints,
    toggleBreakpoint,
    debugStopped,
    failMarker,
  });

  if (openFiles.length === 0) return <EmptyIdePlaceholder style={style} hasToolchain={hasToolchain} />;

  const tabsHeaderProps = {
    openFiles,
    activeFile,
    onSelectFile,
    onCloseFile,
    saveState,
  };

  return (
    <div className="ide-container" style={style} aria-label="IDE Text Editor">
      <IdeTabsHeader {...tabsHeaderProps} />
      <CommitBar
        commitBarOpen={commitBarOpen}
        setCommitBarOpen={setCommitBarOpen}
        onCommitToRecord={onCommitToRecord}
      />
      {isGateFile && <GateFileNote />}
      {/* The gutter mark's words, said once when a failed run marks a line. */}
      <div className="sr-only" role="status">
        {failMarker ? `${failMarkerText(failMarker)}.` : ""}
      </div>
      {/* A breakpoint set or removed from the keyboard (Run > Toggle Breakpoint), said once. */}
      <div className="sr-only" role="status">
        {breakpointNotice}
      </div>
      <CodeMirrorWrapper
        isGateFile={isGateFile}
        loading={loading}
        code={code}
        activeFile={activeFile}
        updateCode={updateCode}
        onFocusEditor={onFocusEditor}
        viewRef={viewRef}
        onEditorUpdate={onEditorUpdate}
        editorTheme={editorTheme}
        extensions={extensions}
        tabIndex={openFiles.indexOf(activeFile)}
      />
      <UnsafeAdvisorBar unsafeAdvice={unsafeAdvice} />
      <IdeStatusBar cursorLine={cursorLine} cursorCol={cursorCol} />
    </div>
  );
}
