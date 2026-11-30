import { useMemo } from "react";
import { keymap, EditorView } from "@codemirror/view";
import { Prec } from "@codemirror/state";
import { indentWithTab } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { rust } from "@codemirror/lang-rust";
import { python } from "@codemirror/lang-python";
import { lintGutter } from "@codemirror/lint";
import type { Diagnostic as ParsedDiagnostic } from "../../content/diagnostics";
import type { Checkpoint } from "../../content/checkpoints";
import {
  useFileDiagnostics,
  useFileLinter,
  useCheckpointDecoration,
  useBreakpointGutter,
  useDebugLineDecoration,
  useFailLineMarker,
} from "./editorDecorations";
import { failMarkerText } from "./failMarker";
import type { CodeLine } from "../help/failure";

// The cursor beside a bracket. Both themes fill the matched bracket's box with a tint, and
// the 1px caret drawn on that box's edge vanished into it: next to `{` you could not tell whether the cursor was
// before or after it. The pair is now marked with an underline only, leaving the glyph and its edges at
// their normal contrast, and the caret is 2px in the app's text colour, which stands off both backgrounds.
// Highest precedence so it wins over the one-dark and light themes, which set the same selectors.
const cursorBesideBrackets = Prec.highest(
  EditorView.theme({
    // The app's own text colour, which already tracks light and dark (a plain theme cannot use `&dark`).
    ".cm-cursor, .cm-dropCursor": { borderLeftWidth: "2px", borderLeftColor: "var(--text-primary, #ffcc66)" },
    // No fill and no outline: a box's left and right edges are exactly where the caret is drawn.
    "&.cm-focused .cm-matchingBracket": {
      backgroundColor: "transparent",
      textDecoration: "underline 2px var(--accent-color)",
      textUnderlineOffset: "3px",
    },
    "&.cm-focused .cm-nonmatchingBracket": {
      backgroundColor: "transparent",
      textDecoration: "underline wavy 1px var(--error-color)",
      textUnderlineOffset: "3px",
    },
  }),
);

// CodeMirror extensions: language by file extension, 4-space indent (Rust/Python convention), and
// Tab-indents-and-stays (the papercut fix — a raw textarea let Tab escape to the terminal). The
// content carries an aria-label so the a11y gate sees a named editor. Escape then Tab still leaves
// the editor for keyboard users.
export function useIdeExtensions({
  activeFile,
  diagnostics,
  checkpoint,
  breakpoints,
  toggleBreakpoint,
  debugStopped,
  failMarker = null,
}: {
  activeFile: string;
  diagnostics?: ParsedDiagnostic[];
  checkpoint?: Checkpoint | null;
  breakpoints: Record<string, number[]>;
  toggleBreakpoint: (file: string, line: number) => void;
  debugStopped: { file?: string; line?: number } | null;
  /** The line the last failed run blames (failMarker.ts). */
  failMarker?: CodeLine | null;
}) {
  const fileDiagnostics = useFileDiagnostics(diagnostics, activeFile);
  const fileLinter = useFileLinter(fileDiagnostics);
  const checkpointDecoration = useCheckpointDecoration(checkpoint, activeFile);
  const breakpointGutterExtension = useBreakpointGutter(activeFile, breakpoints, toggleBreakpoint);
  const debugLineDecoration = useDebugLineDecoration(debugStopped, activeFile);
  const failLine = useFailLineMarker(failMarker, activeFile, failMarker ? failMarkerText(failMarker) : "");

  return useMemo(
    () => [
      ...(activeFile.endsWith(".py") ? [python()] : activeFile.endsWith(".rs") ? [rust()] : []),
      indentUnit.of("    "),
      cursorBesideBrackets,
      fileLinter,
      lintGutter(),
      breakpointGutterExtension,
      checkpointDecoration,
      debugLineDecoration,
      failLine,
      keymap.of([
        {
          // Escape releases focus from the editor — the a11y exit from Tab-indents. A keyboard user
          // presses Escape, then Tab continues past the editor. (When the search panel is open, its own
          // Escape closes it first.)
          key: "Escape",
          run: (view) => {
            view.contentDOM.blur();
            return true;
          },
        },
        indentWithTab,
      ]),
      EditorView.contentAttributes.of({
        "aria-label": "Code editor. Tab indents; press Escape to move focus out.",
        // The editable content is code, not prose. Browser spellcheck flags every identifier as a
        // misspelling, which a screen reader then announces as "misspelled" on nearly every token —
        // noise that buries the actual content. Off is both correct for code and quieter for AT.
        spellcheck: "false",
        autocorrect: "off",
        autocapitalize: "off",
      }),
    ],
    [activeFile, fileLinter, breakpointGutterExtension, checkpointDecoration, debugLineDecoration, failLine],
  );
}
