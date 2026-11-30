import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CodeLanguageContext } from "../../a11y/codeLanguageContext";
import { codeLanguageOf, type CodeLanguage } from "../../a11y/speakableCode";
import { WorkedExamplesComponent } from "../lesson/WorkedExamplesComponent";
import { PitfallsComponent } from "../lesson/PitfallsComponent";
import { SpeakableCode } from "./SpeakableCode";

/** Renders a code block's callers under the language the app provides from the active pack. */
function under(language: CodeLanguage, code: string): string {
  return renderToStaticMarkup(
    <CodeLanguageContext.Provider value={language}>
      <WorkedExamplesComponent examples={[{ title: "Example", code }]} />
      <PitfallsComponent pitfalls={[{ mistake: "A mistake", fix: code }]} />
    </CodeLanguageContext.Provider>,
  ).replace(/&quot;/g, '"');
}

describe("a read-only code block is narrated in the active pack's language", () => {
  it("announces a Python pack's code as Python, with Python's rules, from every caller", () => {
    const html = under(codeLanguageOf({ kind: "python", binary: "python3" }), "nights = hours // 24");
    // Both callers pass the language: two regions, both Python, neither Rust.
    expect(html.match(/aria-label="Python code, described"/g)).toHaveLength(2);
    expect(html).not.toContain("Rust");
    expect(html).toContain("Python code block, 1 line. Line 1, nights = hours floor divided by 24.");
    expect(html).not.toContain("comment:");
  });

  it("announces a Rust pack's code as Rust, with Rust's rules", () => {
    const html = under(codeLanguageOf({ kind: "rust", binary: "cargo" }), "let r = &mut x; // borrow");
    expect(html.match(/aria-label="Rust code, described"/g)).toHaveLength(2);
    expect(html).toContain("Rust code block, 1 line. Line 1, let r = mutable reference to x; comment: borrow.");
  });

  it("calls code outside any pack plain code, never Rust", () => {
    const html = renderToStaticMarkup(<SpeakableCode code="x = 1" language={null} />);
    expect(html).toContain('aria-label="Code, described"');
    expect(html).toContain("Code block, 1 line.");
    expect(html).not.toContain("Rust");
  });
});
