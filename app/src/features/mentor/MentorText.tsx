import React from "react";
import { SpeakableCode } from "../../components/SpeakableCode";
import { useCodeLanguage } from "../../a11y/codeLanguageContext";
import { INLINE_MARK, mentorSegments } from "./mentorMarks";

// The mentor's models write Markdown whether asked to or not, and a learner shouldn't read `**address**`. This draws
// the three marks the models actually use (fenced code, **bold**, `inline code`) as React elements, never as HTML, so
// nothing in an answer can inject markup. Anything else stays the text it was.

/** **bold** and `code` inside a run of prose; a lone asterisk or backtick stays as written. */
function inlineMarks(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE_MARK)) {
    if (m.index > at) nodes.push(text.slice(at, m.index));
    nodes.push(m[1] !== undefined ? <code key={m.index}>{m[1]}</code> : <strong key={m.index}>{m[2]}</strong>);
    at = m.index + m[0].length;
  }
  if (at < text.length) nodes.push(text.slice(at));
  return nodes;
}

export function MentorText({ text }: { text: string }) {
  const language = useCodeLanguage();
  return (
    <div className="mentor-text">
      {mentorSegments(text).map((seg, i) =>
        seg.kind === "code" ? (
          <SpeakableCode key={i} code={seg.code} language={language} className="mentor-code" />
        ) : (
          <div key={i} style={{ whiteSpace: "pre-wrap" }}>
            {inlineMarks(seg.text)}
          </div>
        ),
      )}
    </div>
  );
}
