/**
 * Copying from the reading gives the code, not the transcript. An interactive example shows `>>>` and `...` prompts
 * and the interpreter's answers; pasted into a file or a terminal, those are syntax errors. So copying such a block
 * keeps the prompted lines without their prompts and leaves out the output lines that follow them, as the Python
 * documentation's own copy button does; a block without prompts is copied as it is. A selection that also takes in
 * an example's `pre.output` block copies the example only. What the page displays is never changed.
 */

const PROMPT = /^(>>>|\.\.\.)( |$)/;

/** A code block's text with the interpreter's prompts and output left out, when it is an interactive example. */
export function stripPrompts(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (!lines.some((l) => PROMPT.test(l))) return text;
  return lines
    .filter((l) => PROMPT.test(l))
    .map((l) => l.replace(PROMPT, ""))
    .join("\n");
}

/** One piece of a selection: prose, a code block (an example or any other `pre`), or an example's output block. */
export interface CopySegment {
  kind: "prose" | "code" | "output";
  text: string;
}

/**
 * What a selection copies, or null when the browser's own copy is already right (no code block in it). Output
 * blocks drop out whenever code is selected with them; a selection inside an output block alone copies that output.
 */
export function copyText(segments: readonly CopySegment[]): string | null {
  if (!segments.some((s) => s.kind !== "prose")) return null;
  const hasCode = segments.some((s) => s.kind === "code");
  const kept = segments.filter((s) => s.kind !== "output" || !hasCode);
  if (kept.every((s) => s.kind === "output")) return null;
  const out = kept
    .map((s) => (s.kind === "code" ? stripPrompts(s.text) : s.text))
    .map((t) => t.replace(/\n+$/, ""))
    .filter((t) => t.trim() !== "")
    .join("\n");
  return out;
}

function kindOf(pre: Element): CopySegment["kind"] {
  return pre.classList.contains("output") ? "output" : "code";
}

/** The segments of a selection inside the reading, read from the DOM. */
export function selectionSegments(range: Range): CopySegment[] {
  const start = range.commonAncestorContainer;
  const startEl = start.nodeType === 1 ? (start as Element) : start.parentElement;
  const pre = startEl?.closest("pre");
  if (pre) return [{ kind: kindOf(pre), text: range.toString() }];
  const out: CopySegment[] = [];
  const walk = (node: Node) => {
    // The spoken form of a code block (a11y/readingCode.ts) is for a screen reader, never part of what is copied.
    if (node.nodeType === 1 && (node as Element).hasAttribute("data-spoken-code")) return;
    if (node.nodeType === 1 && (node as Element).tagName === "PRE") {
      out.push({ kind: kindOf(node as Element), text: node.textContent ?? "" });
    } else if (node.nodeType === 1 && (node as Element).querySelector?.("pre")) {
      node.childNodes.forEach(walk);
    } else {
      const text = node.textContent ?? "";
      if (text.trim()) out.push({ kind: "prose", text: text.trim() });
    }
  };
  range.cloneContents().childNodes.forEach(walk);
  return out;
}

/** The reading's copy handler: replaces the clipboard's text only when the selection holds code. */
export function onReadingCopy(e: { clipboardData: DataTransfer | null; preventDefault: () => void }): void {
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !e.clipboardData) return;
  const text = copyText(selectionSegments(sel.getRangeAt(0)));
  if (text === null) return;
  e.clipboardData.setData("text/plain", text);
  e.preventDefault();
}
