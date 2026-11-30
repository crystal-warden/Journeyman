import { useMemo } from "react";
import { GutterMarker, gutter, Decoration, EditorView } from "@codemirror/view";
import { RangeSetBuilder } from "@codemirror/state";
import { linter } from "@codemirror/lint";
import type { Diagnostic as ParsedDiagnostic } from "../../content/diagnostics";
import type { Checkpoint } from "../../content/checkpoints";

class BreakpointMarker extends GutterMarker {
  toDOM() {
    const span = document.createElement("span");
    span.textContent = "🔴";
    span.title = "Breakpoint (click gutter to toggle)";
    span.style.fontSize = "10px";
    span.style.cursor = "pointer";
    span.style.display = "inline-block";
    span.style.lineHeight = "1";
    return span;
  }
}
export const breakpointMarker = new BreakpointMarker();

/** The failing line's gutter mark: a cross with its words as a tooltip and for assistive technology. */
class FailLineMarker extends GutterMarker {
  readonly text: string;
  constructor(text: string) {
    super();
    this.text = text;
  }
  eq(other: FailLineMarker) {
    return other.text === this.text;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = "cm-fail-mark";
    span.textContent = "✕";
    span.title = this.text;
    span.setAttribute("role", "img");
    span.setAttribute("aria-label", this.text);
    return span;
  }
}

/** Whether an editor path and a run's path name the same file. */
function sameFile(a: string, b: string): boolean {
  return a === b || a.endsWith("/" + b) || b.endsWith("/" + a);
}

/**
 * The line a failed run blames, in the open file (failMarker.ts): a mark in its own gutter and a tint on the line,
 * with the mark's words as its accessible name.
 */
export function useFailLineMarker(marker: { file: string; line: number } | null, activeFile: string, text: string) {
  return useMemo(() => {
    if (!marker || !sameFile(marker.file, activeFile)) return [];
    const mark = new FailLineMarker(text);
    return [
      gutter({
        class: "cm-fail-gutter",
        markers: (view) => {
          const builder = new RangeSetBuilder<GutterMarker>();
          if (marker.line > 0 && marker.line <= view.state.doc.lines) {
            const lineObj = view.state.doc.line(marker.line);
            builder.add(lineObj.from, lineObj.from, mark);
          }
          return builder.finish();
        },
      }),
      EditorView.decorations.compute(["doc"], (state) => {
        if (marker.line < 1 || marker.line > state.doc.lines) return Decoration.none;
        return Decoration.set([
          Decoration.line({ attributes: { class: "cm-fail-line" } }).range(state.doc.line(marker.line).from),
        ]);
      }),
    ];
  }, [marker, activeFile, text]);
}

/** A file-type glyph for the tab — Rust, Python, or a generic file. */
export function fileIcon(path: string): string {
  if (path.endsWith(".rs")) return "🦀";
  if (path.endsWith(".py")) return "🐍";
  if (path.endsWith(".toml")) return "⚙️";
  if (path.endsWith(".md")) return "📝";
  return "📄";
}

export function useFileDiagnostics(diagnostics: ParsedDiagnostic[] | undefined, activeFile: string) {
  return useMemo(() => {
    if (!diagnostics || diagnostics.length === 0) return [];
    return diagnostics.filter(
      (d) => d.file === activeFile || activeFile.endsWith("/" + d.file) || d.file.endsWith("/" + activeFile),
    );
  }, [diagnostics, activeFile]);
}

export function useFileLinter(fileDiagnostics: ParsedDiagnostic[]) {
  return useMemo(() => {
    return linter((view) => {
      const doc = view.state.doc;
      return fileDiagnostics.map((d) => {
        const lineNum = Math.max(1, Math.min(d.line, doc.lines));
        const lineObj = doc.line(lineNum);
        let from = lineObj.from + Math.max(0, d.column - 1);
        if (from > lineObj.to) from = lineObj.to;
        if (from < lineObj.from) from = lineObj.from;
        let to = Math.min(from + 1, lineObj.to);
        // rustc reports where a problem starts, not where it ends; underline the whole word there.
        const word = view.state.wordAt(from);
        if (word && word.from === from) to = word.to;
        if (to <= from) to = lineObj.to;
        if (to <= from) to = Math.min(from + 1, doc.length);
        return {
          from,
          to,
          severity: d.severity,
          message: d.code ? `[${d.code}] ${d.message}` : d.message,
        };
      });
    });
  }, [fileDiagnostics]);
}

export function useCheckpointDecoration(checkpoint: Checkpoint | null | undefined, activeFile: string) {
  return useMemo(() => {
    if (!checkpoint) return [];
    const isMatch =
      checkpoint.file === activeFile ||
      activeFile.endsWith("/" + checkpoint.file) ||
      checkpoint.file.endsWith("/" + activeFile);
    if (!isMatch) return [];

    return EditorView.decorations.compute(["doc"], (state) => {
      const lineNum = Math.max(1, Math.min(checkpoint.line, state.doc.lines));
      const lineObj = state.doc.line(lineNum);
      return Decoration.set([
        Decoration.line({
          attributes: { class: "cm-checkpoint-line" },
        }).range(lineObj.from),
      ]);
    });
  }, [checkpoint, activeFile]);
}

export function useBreakpointGutter(
  activeFile: string,
  breakpoints: Record<string, number[]>,
  toggleBreakpoint: (file: string, line: number) => void,
) {
  return useMemo(() => {
    return [
      gutter({
        class: "cm-breakpoint-gutter",
        markers: (view) => {
          const bps = breakpoints[activeFile] || [];
          const builder = new RangeSetBuilder<GutterMarker>();
          for (const lineNum of bps) {
            if (lineNum > 0 && lineNum <= view.state.doc.lines) {
              const lineObj = view.state.doc.line(lineNum);
              builder.add(lineObj.from, lineObj.from, breakpointMarker);
            }
          }
          return builder.finish();
        },
        domEventHandlers: {
          click: (view, line) => {
            const lineNum = view.state.doc.lineAt(line.from).number;
            toggleBreakpoint(activeFile, lineNum);
            return true;
          },
        },
      }),
    ];
  }, [activeFile, breakpoints, toggleBreakpoint]);
}

export function useDebugLineDecoration(debugStopped: { file?: string; line?: number } | null, activeFile: string) {
  return useMemo(() => {
    if (!debugStopped || !debugStopped.file) return [];
    const isMatch =
      debugStopped.file === activeFile ||
      activeFile.endsWith("/" + debugStopped.file) ||
      debugStopped.file.endsWith("/" + activeFile);
    if (!isMatch || !debugStopped.line) return [];

    return EditorView.decorations.compute(["doc"], (state) => {
      const lineNum = Math.max(1, Math.min(debugStopped.line!, state.doc.lines));
      const lineObj = state.doc.line(lineNum);
      return Decoration.set([
        Decoration.line({
          attributes: { class: "cm-debug-stopped-line" },
        }).range(lineObj.from),
      ]);
    });
  }, [debugStopped, activeFile]);
}
