import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { ChapterSummary } from "./ReaderPanel";
import cssRaw from "../../index.css?raw";

describe("the In short box", () => {
  it("is an add-on with its own label and symbol, never one of the reading's headings", () => {
    const html = renderToString(<ChapterSummary summary="A list keeps order; a dict maps keys." />);
    expect(html).toMatch(/^<aside class="addon" aria-label="In short"/);
    expect(html).toContain('<span class="addon-mark" aria-hidden="true">');
    expect(html).toContain("In short");
    expect(html).not.toMatch(/<h[1-6]/);
    expect(html).toContain("<p>A list keeps order; a dict maps keys.</p>");
  });

  it("shows an older pack's array as paragraphs, and nothing without a summary", () => {
    expect(renderToString(<ChapterSummary summary={["One.", "Two."]} />)).toContain("<p>One.</p><p>Two.</p>");
    expect(renderToString(<ChapterSummary summary="" />)).toBe("");
    expect(renderToString(<ChapterSummary />)).toBe("");
  });

  it("gives a pack's aside.pack-note the same look, and labels an example's output", () => {
    const css: string = cssRaw;
    expect(css).toMatch(/\.addon,\s*\n\.book-section aside\.pack-note \{/);
    expect(css).toMatch(/\.book-section pre\.output::before \{\s*\n\s*content: "Output";/);
  });
});
