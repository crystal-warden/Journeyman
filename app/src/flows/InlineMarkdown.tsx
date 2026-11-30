import React from "react";
import { isLocalUrl, useLocalPage } from "../features/browser/localPage";

/**
 * Render the small amount of Markdown lesson prose uses: fenced code blocks, paragraphs, `code`, **bold**,
 * _italic_ and *italic*.
 *
 * Deliberately returns React elements rather than an HTML string — there is no
 * `dangerouslySetInnerHTML` here, so lesson text can never inject markup into the webview no
 * matter what a flow document contains. That matters because flows are authored content and, in a
 * Tauri app, an injected script reaches `invoke()`.
 *
 * A scanner, not a regular expression, because code is the point of most lessons and must come through exactly:
 * an underscore is emphasis only at a word's edge (`_this_`), never inside a name (`first_line`, `__doc__`,
 * `case _:`), and a fenced block keeps its lines and indentation. Anything it does not recognise is plain text.
 */

const FENCE = /```[\w+-]*[ \t]*\n([\s\S]*?)\n?```/g;
const WORD = /[\p{L}\p{N}_]/u;

function isWord(ch: string | undefined): boolean {
  return ch !== undefined && WORD.test(ch);
}

/** Inline spans of one paragraph: `code` first (nothing inside it is Markdown), then **bold** and _italic_. */
function inline(text: string, key: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let plain = "";
  const flush = () => {
    if (plain) out.push(plain);
    plain = "";
  };
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "`") {
      const end = text.indexOf("`", i + 1);
      if (end > i + 1) {
        flush();
        const code = text.slice(i + 1, end);
        // An address on this computer opens in the Browser tab: the Try-its of the web lessons name their pages so.
        out.push(
          isLocalUrl(code) ? (
            <button
              key={`${key}-${i}`}
              type="button"
              className="local-link"
              title="Open in the Browser tab"
              onClick={() => useLocalPage.getState().open(code)}
            >
              <code>{code}</code>
            </button>
          ) : (
            <code key={`${key}-${i}`}>{code}</code>
          ),
        );
        i = end + 1;
        continue;
      }
    } else if (text.startsWith("**", i)) {
      const end = text.indexOf("**", i + 2);
      if (end > i + 2) {
        flush();
        out.push(<strong key={`${key}-${i}`}>{inline(text.slice(i + 2, end), `${key}-${i}`)}</strong>);
        i = end + 2;
        continue;
      }
    } else if (
      (ch === "_" || ch === "*") &&
      !isWord(text[i - 1]) &&
      text[i + 1] !== undefined &&
      !/[\s_*]/.test(text[i + 1])
    ) {
      // Emphasis opens at a word's start and closes at a word's end: `_like this_` or `*like this*`, never
      // `by_category` or `2 * 3` (the Python pack's defined terms showed their stars, 2026-10-13).
      let end = text.indexOf(ch, i + 1);
      while (end !== -1 && (isWord(text[end + 1]) || /\s/.test(text[end - 1]))) end = text.indexOf(ch, end + 1);
      if (end !== -1 && !text.slice(i, end).includes("`")) {
        flush();
        out.push(<em key={`${key}-${i}`}>{text.slice(i + 1, end)}</em>);
        i = end + 1;
        continue;
      }
    }
    plain += ch;
    i++;
  }
  flush();
  return out;
}

/** A pipe table's cells: `| a | b |` is ["a", "b"]. */
function cells(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

/** A block whose every line starts with `|` is a table, its second line the `|---|` rule under the header. */
function table(lines: string[], key: string): React.ReactNode {
  const [head, , ...rows] = lines;
  return (
    <table key={key} className="md-table">
      <thead>
        <tr>
          {cells(head).map((c, i) => (
            <th key={i}>{inline(c, `${key}-h${i}`)}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, r) => (
          <tr key={r}>
            {cells(row).map((c, i) => (
              <td key={i}>{inline(c, `${key}-${r}-${i}`)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/**
 * A paragraph that lists cases, each sentence opening on a code span (the "Read the failure" detours: "`KeyError: 'x'`
 * means ... `Called f(1)` with `It returned 2` and `Expected 3` means ..."), is shown one case to a line; run together,
 * six cases and the labels inside them read as one block. Null for any other paragraph, which stays whole.
 */
function caseSentences(p: string): string[] | null {
  if (p.includes("\n")) return null;
  const parts = p.split(/(?<=[.!?])\s+(?=`)/);
  if (parts.length < 3) return null;
  // A split inside a code span would leave an odd number of backticks in a piece.
  if (parts.some((part) => (part.match(/`/g) ?? []).length % 2 !== 0)) return null;
  const leading = parts.filter((part) => part.startsWith("`")).length;
  return leading >= 3 ? parts : null;
}

/** Paragraphs, separated by blank lines; a single line break inside one stays a space, as Markdown has it. A block
 * of `|` lines is a table, and a block of `- ` lines a list. */
function paragraphs(text: string, key: string): React.ReactNode[] {
  return text
    .split(/\n[ \t]*\n/)
    .map((p) => p.trim())
    .filter((p) => p !== "")
    .map((p, n) => {
      const lines = p.split("\n").map((l) => l.trim());
      if (lines.length >= 2 && lines.every((l) => l.startsWith("|")) && /^\|[\s|:-]+\|?$/.test(lines[1])) {
        return table(lines, `${key}-p${n}`);
      }
      if (lines.every((l) => l.startsWith("- "))) {
        return (
          <ul key={`${key}-p${n}`} className="md-list">
            {lines.map((l, i) => (
              <li key={i}>{inline(l.slice(2), `${key}-p${n}-${i}`)}</li>
            ))}
          </ul>
        );
      }
      const cases = caseSentences(p);
      if (cases) {
        return cases.map((c, i) => (
          <span key={`${key}-p${n}-c${i}`} className="md-para md-case">
            {inline(c, `${key}-p${n}-c${i}`)}
          </span>
        ));
      }
      return (
        <span key={`${key}-p${n}`} className="md-para">
          {inline(p, `${key}-p${n}`)}
        </span>
      );
    });
}

export function InlineMarkdown({ text }: { text: string }): React.ReactElement {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(FENCE)) {
    out.push(...paragraphs(text.slice(last, m.index), `t${last}`));
    out.push(
      <pre key={`f${m.index}`} className="md-code">
        <code>{m[1]}</code>
      </pre>,
    );
    last = m.index + m[0].length;
  }
  const rest = text.slice(last);
  // Text with no paragraph break and no fence renders as bare inline spans, as it always has.
  if (last === 0 && !/\n[ \t]*\n/.test(rest)) return <>{inline(rest, "t")}</>;
  out.push(...paragraphs(rest, `t${last}`));
  return <>{out}</>;
}
