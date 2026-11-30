import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { LegalMarkdown } from "./legalMarkdown";
import { SITE } from "./legalInline";

const html = (source: string) => renderToStaticMarkup(<LegalMarkdown source={source} />);

describe("the notices' Markdown", () => {
  it("makes headings one level under the dialog's section headings", () => {
    expect(html("## In short")).toBe("<h4>In short</h4>");
  });

  it("joins wrapped lines into one paragraph and keeps inline code and bold", () => {
    expect(html("one `two`\nthree **four**")).toBe("<p>one <code>two</code> three <strong>four</strong></p>");
  });

  it("makes lists, ordered lists and quotes", () => {
    expect(html("- a\n- b")).toBe("<ul><li>a</li><li>b</li></ul>");
    expect(html("1. a\n2. b")).toBe("<ol><li>a</li><li>b</li></ol>");
    expect(html("> It sounds hard.\n> Call 988.")).toBe("<blockquote>It sounds hard. Call 988.</blockquote>");
  });

  it("makes a table with column headers", () => {
    const t = html("| What | Why |\n|---|---|\n| Work | Yours |");
    expect(t).toContain('<th scope="col">What</th>');
    expect(t).toContain("<td>Yours</td>");
  });

  it("makes no anchors: a link keeps its words and shows where it points", () => {
    const t = html(
      "See the [AI mentor page](/products/journeyman/ai), [GitHub](https://github.com/x) and [a@b.c](mailto:a@b.c).",
    );
    expect(t).not.toMatch(/<a\b/);
    expect(t).toContain(`AI mentor page (${SITE}/products/journeyman/ai)`);
    expect(t).toContain("GitHub (github.com/x)");
    expect(t).toContain(" and a@b.c.");
  });

  it("never sets HTML from the text", () => {
    expect(html("<img src=x onerror=alert(1)>")).toBe("<p>&lt;img src=x onerror=alert(1)&gt;</p>");
  });
});
