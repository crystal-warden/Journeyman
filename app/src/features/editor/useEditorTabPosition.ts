import { useRef, useEffect } from "react";
import { EditorView, type ViewUpdate } from "@codemirror/view";
import { useUiStore } from "../../store/uiStore";

interface RevealTarget {
  file: string;
  line: number;
  column: number;
  id: number;
}

// Restore this file's caret + scroll when it becomes active. Runs after the editor child has
// applied the new document (child effects flush before this parent effect), so the positions are
// clamped against the file we're actually showing. A file with no memory yet opens at the top.
function useEditorRestorePosition(
  viewRef: React.RefObject<EditorView | null>,
  posByFile: React.MutableRefObject<Record<string, { anchor: number; head: number; top: number }>>,
  activeFile: string,
) {
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const saved = posByFile.current[activeFile];
    const len = view.state.doc.length;
    const clamp = (n: number) => Math.max(0, Math.min(n, len));
    const anchor = saved ? clamp(saved.anchor) : 0;
    const head = saved ? clamp(saved.head) : 0;
    view.dispatch({ selection: { anchor, head } });
    if (saved) {
      requestAnimationFrame(() => {
        view.scrollDOM.scrollTop = saved.top;
      });
    }
  }, [activeFile, posByFile, viewRef]);
}

// Reveal target (clicking a diagnostic location in terminal)
function useEditorRevealTarget(
  viewRef: React.RefObject<EditorView | null>,
  activeFile: string,
  revealTarget?: RevealTarget | null,
) {
  useEffect(() => {
    if (!revealTarget) return;
    const view = viewRef.current;
    if (!view) return;
    const isMatch =
      revealTarget.file === activeFile ||
      activeFile.endsWith("/" + revealTarget.file) ||
      revealTarget.file.endsWith("/" + activeFile);
    if (!isMatch) return;

    const doc = view.state.doc;
    const targetLine = Math.max(1, Math.min(revealTarget.line, doc.lines));
    const lineObj = doc.line(targetLine);
    const pos = Math.min(lineObj.from + Math.max(0, revealTarget.column - 1), lineObj.to);

    view.dispatch({
      selection: { anchor: pos, head: pos },
      effects: EditorView.scrollIntoView(pos, { y: "center" }),
    });
    view.focus();
  }, [revealTarget, activeFile, viewRef]);
}

export function useEditorTabPosition(activeFile: string, revealTarget?: RevealTarget | null) {
  // The live editor, captured on create, so the toolbar Find button and the per-tab position
  // restore can drive it directly.
  const viewRef = useRef<EditorView | null>(null);
  const setCursor = useUiStore((s) => s.setCursor);

  // Per-tab memory: where the caret sat and how far the file was scrolled, so switching tabs and
  // coming back lands you exactly where you left off instead of at the top. Keyed by file path; a
  // ref (not state) because it must not trigger renders and its writes are a side effect of editing.
  const posByFile = useRef<Record<string, { anchor: number; head: number; top: number }>>({});

  useEditorRestorePosition(viewRef, posByFile, activeFile);
  useEditorRevealTarget(viewRef, activeFile, revealTarget);

  const onEditorUpdate = (vu: ViewUpdate) => {
    if (vu.selectionSet || vu.docChanged) {
      const sel = vu.state.selection.main;
      const line = vu.state.doc.lineAt(sel.head);
      setCursor(line.number, sel.head - line.from + 1);
      // Remember where this file is, so returning to its tab restores the caret + scroll.
      posByFile.current[activeFile] = {
        anchor: sel.anchor,
        head: sel.head,
        top: vu.view.scrollDOM.scrollTop,
      };
    }
  };

  return { viewRef, onEditorUpdate };
}
