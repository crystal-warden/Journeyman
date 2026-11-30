// The marks the mentor's models write, found in plain text (MentorText.tsx draws them).

/** `inline code` and **bold**, the two inline marks drawn; a lone asterisk or backtick matches neither. */
export const INLINE_MARK = /`([^`\n]+)`|\*\*([^*\n]+?)\*\*/g;

export type MentorSegment = { kind: "text"; text: string } | { kind: "code"; code: string };

/** Splits an answer at its ``` fences. An unclosed fence runs to the end, as Markdown renderers treat it. */
export function mentorSegments(text: string): MentorSegment[] {
  const out: MentorSegment[] = [];
  const fence = /^```[^\n]*\n([\s\S]*?)(?:^```[ \t]*$|$(?![\s\S]))/gm;
  let at = 0;
  for (const m of text.matchAll(fence)) {
    const before = text.slice(at, m.index).replace(/\n$/, "");
    if (before) out.push({ kind: "text", text: before });
    out.push({ kind: "code", code: m[1].replace(/\n$/, "") });
    at = m.index + m[0].length;
    if (text[at] === "\n") at += 1;
  }
  const rest = text.slice(at);
  if (rest) out.push({ kind: "text", text: rest });
  return out;
}

/** The answer as it reads on screen, marks removed: what a learner selecting all of it copies. */
export function mentorShownText(text: string): string {
  return mentorSegments(text)
    .map((seg) => (seg.kind === "code" ? seg.code : seg.text.replace(INLINE_MARK, "$1$2")))
    .join("\n");
}
