import { speakableCode, type CodeLanguage } from "./speakableCode";

/** Marks the narration the reader adds before a code block, so copying and the narration itself can find it. */
export const SPOKEN_CODE_ATTR = "data-spoken-code";

/**
 * The reading's code blocks, given the spoken form the worked examples have (`SpeakableCode`).
 *
 * The reading is the pack's HTML, so its `<pre>` blocks are not React components. After the HTML is sanitized, each
 * code block gets the same alternative: a named region, visually hidden, that narrates the code line by line in the
 * pack's language, placed before the block, and the visual block is hidden from assistive technology so it is not
 * read twice. What an example prints (`pre.output`) is left as it is: it is text the program wrote, read as written.
 * The narration is not selectable and the reader's copy handler skips it, so copying still gives the code.
 */
export function withSpokenCode(html: string, language: CodeLanguage): string {
  if (!html.includes("<pre")) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  for (const pre of template.content.querySelectorAll("pre")) {
    if (pre.classList.contains("output") || pre.previousElementSibling?.hasAttribute(SPOKEN_CODE_ATTR)) continue;
    const code = (pre.textContent ?? "").replace(/\n+$/, "");
    if (!code.trim()) continue;
    const spoken = document.createElement("div");
    spoken.setAttribute(SPOKEN_CODE_ATTR, "");
    spoken.setAttribute("role", "region");
    spoken.setAttribute("aria-label", `${language ? `${language} code` : "Code"}, described`);
    spoken.className = "sr-only spoken-code";
    spoken.textContent = speakableCode(code, language);
    pre.before(spoken);
    pre.setAttribute("aria-hidden", "true");
  }
  return template.innerHTML;
}
