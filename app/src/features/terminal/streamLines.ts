/**
 * Merge streamed program output into terminal lines. Output arrives in arbitrary chunks, so a line can
 * span chunks, and a prompt written without a newline (`print!("Guess: ")`) must still be visible while
 * the program waits. The last line stays "open" until a newline closes it, and the next chunk continues
 * it rather than starting a new one.
 *
 * Three bounds keep a runaway program from growing memory or the work done per chunk: a line longer than
 * `maxLineChars` is cut and marked (the rest of it is dropped until its newline), the lines kept are
 * limited by count and by total characters when the caller asks for it (the terminal does), and only the
 * lines a chunk touches are rebuilt, so a chunk costs the lines it brings and not the whole history.
 */
export interface StreamState {
  lines: string[];
  /** Whether the last line is still open (its newline has not arrived yet). */
  open: boolean;
}

export interface StreamBounds {
  /** Longest a single line may grow before the rest of it is dropped. */
  maxLineChars?: number;
  /** Most lines kept; the oldest are dropped first. */
  maxLines?: number;
  /** Most characters kept over all lines; the oldest lines are dropped first. */
  maxTotalChars?: number;
}

export const DEFAULT_MAX_LINE_CHARS = 4096;
export const LINE_CUT_MARK = " … [line cut]";

/** Join `piece` onto `line` without letting the line pass `max`; once cut, the line takes nothing more. */
function appendBounded(line: string, piece: string, max: number): string {
  if (line.endsWith(LINE_CUT_MARK)) return line;
  if (line.length + piece.length <= max) return line + piece;
  return line + piece.slice(0, Math.max(0, max - line.length)) + LINE_CUT_MARK;
}

function cutLine(line: string, max: number): string {
  return line.length <= max ? line : line.slice(0, max) + LINE_CUT_MARK;
}

export function mergeStream(state: StreamState, chunk: string, bounds: StreamBounds = {}): StreamState {
  if (chunk === "") return state;
  const maxLine = bounds.maxLineChars ?? DEFAULT_MAX_LINE_CHARS;
  const parts = chunk.replace(/\r\n/g, "\n").split("\n");
  const endsClosed = chunk.endsWith("\n");
  // A trailing newline leaves an empty final part: the line is closed and nothing is open.
  if (endsClosed) parts.pop();

  const continuing = state.open && state.lines.length > 0;
  const added = continuing ? parts.length - 1 : parts.length;
  // Of the old lines, keep only as many as the bound leaves room for (the open line is among them if it continues).
  const keepOld =
    bounds.maxLines === undefined
      ? state.lines.length
      : Math.max(0, Math.min(state.lines.length, bounds.maxLines - added));
  const lines = keepOld === state.lines.length ? state.lines.slice() : state.lines.slice(state.lines.length - keepOld);

  let first = 0;
  if (continuing && lines.length > 0) {
    lines[lines.length - 1] = appendBounded(lines[lines.length - 1], parts[0], maxLine);
    first = 1;
  }
  for (let i = first; i < parts.length; i++) lines.push(cutLine(parts[i], maxLine));
  if (bounds.maxLines !== undefined && lines.length > bounds.maxLines) lines.splice(0, lines.length - bounds.maxLines);

  if (bounds.maxTotalChars !== undefined) {
    let total = 0;
    for (const l of lines) total += l.length;
    let drop = 0;
    while (total > bounds.maxTotalChars && drop < lines.length - 1) total -= lines[drop++].length;
    if (drop > 0) lines.splice(0, drop);
  }
  return { lines, open: !endsClosed };
}
