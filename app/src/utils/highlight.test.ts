import { describe, it, expect } from "vitest";
import { highlightRust } from "./highlight";

// Strip every <span class="hl-*"> ... </span> wrapper; whatever remains must equal the html-escaped
// source. This is the definitive guard: highlighting may only ADD spans, never corrupt the text.
function stripSpans(html: string): string {
  return html.replace(/<span class="hl-[a-z]+">/g, "").replace(/<\/span>/g, "");
}
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

describe("highlightRust", () => {
  it("wraps keywords, types, strings, and comments", () => {
    const out = highlightRust('let s: String = "hi"; // note');
    expect(out).toContain('<span class="hl-keyword">let</span>');
    expect(out).toContain('<span class="hl-type">String</span>');
    expect(out).toContain('<span class="hl-string">"hi"</span>');
    expect(out).toContain('<span class="hl-comment">// note</span>');
  });

  it("NEVER leaks class-attribute markup as text (the recurring regression)", () => {
    // The broken sequential version produced text like  "hl-keyword">fn main()  because the string
    // regex re-matched the class attributes it injected. Assert that can't happen.
    const code = 'fn main() { let s = "keyword: let fn"; }';
    const out = highlightRust(code);
    expect(out).not.toMatch(/"hl-\w+">"hl-/); // a class attr wrapped by the string regex
    expect(stripSpans(out)).toBe(esc(code)); // text preserved exactly, only spans added
  });

  it("escapes HTML so injected code can't break the editor", () => {
    const out = highlightRust("let v: Vec<u8> = vec![];");
    expect(out).toContain("&lt;");
    expect(out).toContain("&gt;");
    expect(out).not.toContain("<u8>"); // raw angle brackets never survive
  });
});
