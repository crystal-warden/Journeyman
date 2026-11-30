import { EditorView } from "@codemirror/view";
import { openSearchPanel } from "@codemirror/search";
import { useUiStore } from "../../store/uiStore";
import { indentLess, indentMore } from "@codemirror/commands";

/**
 * The editor's own commands, reachable from outside the editor component (the menu bar).
 *
 * The view is found from the DOM rather than threaded through props: there is one code editor in the
 * window, and CodeMirror maps its root element back to its view. Null when no editor is mounted (the
 * Flow Lab is showing, or no pack is loaded), and every caller treats that as "nothing to do".
 */
export function activeEditorView(): EditorView | null {
  if (typeof document === "undefined") return null;
  const dom = document.querySelector<HTMLElement>(".cm-editor");
  return dom ? EditorView.findFromDOM(dom) : null;
}

/** True when keyboard focus is inside the code editor. */
export function editorHasFocus(): boolean {
  if (typeof document === "undefined") return false;
  return !!(document.activeElement as Element | null)?.closest?.(".cm-editor");
}

/** Open the editor's find-and-replace panel (the same panel as the editor's Find button). */
export function openEditorSearch(): boolean {
  const view = activeEditorView();
  if (!view) return false;
  openSearchPanel(view);
  view.focus();
  return true;
}

/**
 * Indent or outdent the selection. ⌘[ and ⌘] are the editor's indent keys and also the menu's
 * Previous and Next Section; where the menu bar takes the key before the editor sees it, the menu's
 * handler calls this while the editor has focus, so indenting keeps working.
 */
export function indentEditor(direction: "less" | "more"): boolean {
  const view = activeEditorView();
  if (!view) return false;
  return (direction === "less" ? indentLess : indentMore)(view);
}

/**
 * Toggle a breakpoint on the line of the editor's cursor, the keyboard route to what a click in the gutter does
 * (WCAG 2.1.1). It goes through the same store action as the gutter, which is what a debug session reads its
 * breakpoints from, and says what it did in the editor's status region. Returns the line, or null with no editor.
 */
export function toggleBreakpointAtCursor(file: string): number | null {
  const view = activeEditorView();
  if (!view) return null;
  const line = view.state.doc.lineAt(view.state.selection.main.head).number;
  const ui = useUiStore.getState();
  const had = (ui.breakpoints[file] || []).includes(line);
  ui.toggleBreakpoint(file, line);
  ui.setBreakpointNotice(had ? `Breakpoint removed from line ${line}` : `Breakpoint set on line ${line}`);
  return line;
}
