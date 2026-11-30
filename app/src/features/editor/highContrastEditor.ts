import { EditorView } from "@codemirror/view";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import type { Extension } from "@codemirror/state";

/**
 * The editor in the app's High Contrast, Basalt, Aurora, Nightshade, Tessera, Pastel Prism and Nishiki themes. One Dark
 * draws its own grey ground and syntax colours, some of them near 4:1, so in these themes the editor takes the theme's
 * tokens instead: the theme's editor ground and text, and syntax colours from `--syntax-*`, each graded at 7:1 on that
 * ground (a11y/contrast.ts). Comments are also set in italics and invalid code is underlined, so neither is told apart by
 * colour alone.
 *
 * The same chrome serves a dark ground and a light one; only CodeMirror's `dark` flag differs, which picks the base
 * theme's `&dark` or `&light` rules for what the tokens do not name (the cursor's default, the panel scrollbars). The
 * dark themes share `highContrastEditor`; the light ones, Pastel Prism and Nishiki, share `lightTokenEditor`.
 */
function chrome(dark: boolean): Extension {
  return EditorView.theme(
    {
      "&": { color: "var(--text-primary)", backgroundColor: "var(--bg-editor)" },
      ".cm-content": { caretColor: "var(--text-primary)" },
      ".cm-gutters": {
        backgroundColor: "var(--bg-editor)",
        color: "var(--text-secondary)",
        borderRight: "1px solid var(--border-color)",
      },
      ".cm-activeLine": { backgroundColor: "transparent", outline: "1px solid var(--border-color)" },
      ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--text-primary)", fontWeight: "700" },
      "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
        backgroundColor: "var(--bg-active)",
      },
      ".cm-tooltip": {
        backgroundColor: "var(--tooltip-bg)",
        color: "var(--tooltip-text)",
        border: "1px solid var(--tooltip-border)",
      },
      ".cm-panels": { backgroundColor: "var(--bg-panel)", color: "var(--text-primary)" },
      ".cm-searchMatch": { outline: "1px solid var(--accent-color)", backgroundColor: "transparent" },
    },
    { dark },
  );
}

const syntax = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.operatorKeyword, tags.modifier], color: "var(--syntax-keyword)" },
  { tag: [tags.string, tags.special(tags.string), tags.regexp, tags.character], color: "var(--syntax-string)" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--syntax-number)" },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
    color: "var(--syntax-comment)",
    fontStyle: "italic",
  },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "var(--syntax-type)" },
  {
    tag: [
      tags.function(tags.variableName),
      tags.function(tags.propertyName),
      tags.definition(tags.function(tags.variableName)),
    ],
    color: "var(--syntax-function)",
  },
  { tag: [tags.macroName, tags.meta, tags.attributeName], color: "var(--syntax-type)" },
  { tag: tags.invalid, color: "var(--error-color)", textDecoration: "underline wavy" },
]);

/** The token-driven editor on the dark themes' grounds (High Contrast, Basalt, Aurora, Nightshade, Tessera). */
export const highContrastEditor: Extension = [chrome(true), syntaxHighlighting(syntax)];

/** The same editor on a light theme's ground (Pastel Prism, Nishiki): the theme's tokens, with CodeMirror told the ground is light. */
export const lightTokenEditor: Extension = [chrome(false), syntaxHighlighting(syntax)];
