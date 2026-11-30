// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { mount, violations } from "./axeRender";
import { withSpokenCode } from "./readingCode";
import { CodeLanguageContext } from "./codeLanguageContext";
import { selectionSegments, copyText } from "../features/reader/copyCode";
import { ReaderPanel } from "../features/reader/ReaderPanel";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const PAGE = [
  "<h2>Totals</h2>",
  "<p>Add the week's units:</p>",
  "<pre><code>def total(week):\n    return sum(n.units for n in week)  # every night\n</code></pre>",
  '<pre class="output"><code>17\n</code></pre>',
  "<p>That is the whole function.</p>",
].join("");

function parse(html: string): HTMLElement {
  const div = document.createElement("div");
  div.innerHTML = html;
  return div;
}

describe("code blocks in the reading have a spoken form", () => {
  it("adds a narration in the pack's language before each code block and hides the visual block from the reader", () => {
    const page = parse(withSpokenCode(PAGE, "Python"));
    const spoken = page.querySelectorAll("[data-spoken-code]");
    expect(spoken).toHaveLength(1);
    const region = spoken[0];
    expect(region.getAttribute("role")).toBe("region");
    expect(region.getAttribute("aria-label")).toBe("Python code, described");
    expect(region.classList.contains("sr-only")).toBe(true);
    // The same narration the worked examples give: language, line count, line by line, the comment read as one.
    expect(region.textContent).toMatch(
      /^Python code block, 2 lines\. Line 1, def total open paren week close paren block begins\. Line 2, indented 1, return sum /,
    );
    expect(region.textContent).toContain("comment: every night");
    expect(region.nextElementSibling?.tagName).toBe("PRE");
    expect(region.nextElementSibling?.getAttribute("aria-hidden")).toBe("true");
  });

  it("leaves what a program printed as it is, and is idempotent", () => {
    const once = withSpokenCode(PAGE, "Python");
    const page = parse(once);
    const output = page.querySelector("pre.output")!;
    expect(output.hasAttribute("aria-hidden")).toBe(false);
    expect(output.previousElementSibling?.hasAttribute("data-spoken-code")).toBe(false);
    expect(withSpokenCode(once, "Python")).toBe(once);
  });

  it("names no language it does not know, and leaves a page without code untouched", () => {
    expect(parse(withSpokenCode(PAGE, null)).querySelector("[data-spoken-code]")?.getAttribute("aria-label")).toBe(
      "Code, described",
    );
    expect(withSpokenCode("<p>No code here.</p>", "Rust")).toBe("<p>No code here.</p>");
  });

  it("is never copied: a selection across the block copies the code", () => {
    const page = parse(withSpokenCode(PAGE, "Python"));
    document.body.appendChild(page);
    const range = document.createRange();
    range.selectNodeContents(page);
    const copied = copyText(selectionSegments(range))!;
    expect(copied).toContain("def total(week):");
    expect(copied).not.toContain("Python code block");
    page.remove();
  });

  it("the reader renders it in the pack's language, and axe finds nothing", async () => {
    const { container, unmount } = await mount(
      <CodeLanguageContext.Provider value="Python">
        <ReaderPanel
          chapters={[{ id: "tut-04", title: "Totals", content: PAGE }]}
          activeChapterIndex={0}
          setActiveChapterIndex={() => {}}
          readerTab="reader"
          setReaderTab={() => {}}
          lessonNotice={null}
          packNotice={null}
        />
      </CodeLanguageContext.Provider>,
    );
    const region = container.querySelector(".book-section [data-spoken-code]");
    expect(region?.getAttribute("aria-label")).toBe("Python code, described");
    expect(container.querySelector(".book-section pre:not(.output)")?.getAttribute("aria-hidden")).toBe("true");
    expect(await violations(container)).toEqual([]);
    await unmount();
  });
});
