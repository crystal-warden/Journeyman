import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { InlineMarkdown } from "./InlineMarkdown";
import css from "../index.css?raw";

const html = (text: string) => renderToStaticMarkup(<InlineMarkdown text={text} />);

describe("InlineMarkdown", () => {
  it("keeps underscores inside names, where they were once eaten", () => {
    expect(html("Total by_category the same way, then by_supplier.items().")).toBe(
      "Total by_category the same way, then by_supplier.items().",
    );
    expect(html("print(disposition.__doc__) and disposition.__annotations__")).not.toContain("<em>");
    expect(html("and `case _:` is the wildcard: `_` matches anything")).toBe(
      "and <code>case _:</code> is the wildcard: <code>_</code> matches anything",
    );
  });

  it("still reads _emphasis_ at a word's edges, and **bold** and `code`", () => {
    expect(html("a _real_ word, **strong**, and `x_y`")).toBe(
      "a <em>real</em> word, <strong>strong</strong>, and <code>x_y</code>",
    );
  });

  it("reads *emphasis* with stars too, and leaves arithmetic alone", () => {
    expect(html("a *finding* is one record")).toBe("a <em>finding</em> is one record");
    expect(html("units * 2 and 2*3 and a**b")).not.toContain("<em>");
  });

  it("renders a fenced block as code, lines and indentation kept", () => {
    const out = html("Write:\n\n```python\ndef f():\n    return first_line\n```\n\nThen run it.");
    expect(out).toContain('<pre class="md-code"><code>def f():\n    return first_line</code></pre>');
    expect(out).toContain('<span class="md-para">Write:</span>');
    expect(out).toContain('<span class="md-para">Then run it.</span>');
    expect(out).not.toContain("```");
  });

  it("renders a pipe table and a dash list, the data a step gives to type in", () => {
    const out = html("From this table:\n\n| Lot | Units |\n|---|---|\n| L1001 | 12 |\n| `L1002` | 4 |\n\n- one\n- two");
    expect(out).toContain('<table class="md-table"><thead><tr><th>Lot</th><th>Units</th></tr></thead>');
    expect(out).toContain("<tr><td>L1001</td><td>12</td></tr><tr><td><code>L1002</code></td><td>4</td></tr>");
    expect(out).toContain('<ul class="md-list"><li>one</li><li>two</li></ul>');
    expect(out).not.toContain("|---|");
  });

  it("escapes anything that looks like markup", () => {
    expect(html("<script>x</script> `<b>`")).toBe("&lt;script&gt;x&lt;/script&gt; <code>&lt;b&gt;</code>");
  });

  it("an address on this computer becomes a link to the Browser tab; any other stays code", () => {
    const out = html("Open `http://127.0.0.1:7880/board` or `https://example.com/`.");
    expect(out).toContain(
      '<button type="button" class="local-link" title="Open in the Browser tab"><code>http://127.0.0.1:7880/board</code></button>',
    );
    expect(out).toContain("<code>https://example.com/</code>");
  });

  it("shows a paragraph of cases one case to a line, labels and all", () => {
    const text =
      "**Read the failure.**\n\n`KeyError: 'x'` means the key is missing. `Called f(1)` with `It returned 2` and `Expected 3` means the sum is off. " +
      "`'Peak: 6'` under `It printed` means the same. Fix it and run `python -m unittest` again.";
    const out = html(text);
    expect(out).toContain(
      '<span class="md-para md-case"><code>KeyError: &#x27;x&#x27;</code> means the key is missing.</span>',
    );
    expect(out).toContain(
      '<span class="md-para md-case"><code>Called f(1)</code> with <code>It returned 2</code> and <code>Expected 3</code> means the sum is off.</span>',
    );
    expect(out).toContain(
      '<span class="md-para md-case"><code>&#x27;Peak: 6&#x27;</code> under <code>It printed</code> means the same. Fix it and run <code>python -m unittest</code> again.</span>',
    );
  });

  it("leaves an ordinary paragraph whole, even one that mentions code twice", () => {
    const out = html("Intro.\n\nUse `a` here. Then `b` there.");
    expect(out).toContain('<span class="md-para">Use <code>a</code> here. Then <code>b</code> there.</span>');
  });

  it("draws every paragraph as a block wherever the text is shown, so two never join without a space", () => {
    expect(css).toMatch(/\n\.md-para\s*\{\s*display:\s*block;/);
  });
});
