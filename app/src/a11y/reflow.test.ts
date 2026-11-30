import { describe, expect, it } from "vitest";
import cssRaw from "../index.css?raw";
import appSrc from "../App.tsx?raw";
import skipSrc from "./SkipLinks.tsx?raw";

/**
 * Reflow (WCAG 1.4.10) and text spacing (WCAG 1.4.12) in the reading and the lesson panel.
 *
 * jsdom has no layout, so this test holds the stylesheet to the rules that make reflow work, and the layout itself
 * was measured by hand in a browser, a 320 CSS px
 * column (a 1280 px window at 400% zoom) holding a reading page and a lesson, at 16 px and at 32 px root text, with
 * and without the 1.4.12 overrides (line height 1.5, paragraph spacing 2em, letter spacing 0.12em, word spacing
 * 0.16em). Nothing but a code block scrolled sideways and nothing was clipped. Before the fix the lesson panel
 * scrolled sideways at 32 px text: a long command in a run button and inline code in a step did not wrap.
 *
 * What may scroll in two dimensions is what WCAG exempts: a code block (`pre`) and a data table, which scroll inside
 * themselves.
 */
const css: string = cssRaw;

interface Rule {
  selector: string;
  body: string;
}

function rules(text: string): Rule[] {
  const out: Rule[] = [];
  for (const m of text.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    out.push({ selector: m[1].replace(/\s+/g, " ").trim(), body: m[2] });
  }
  return out;
}

/** The reading (book content and the pack's HTML in it), the lesson panel and its steps, quizzes and visualizations. */
const TEXT_SURFACE = /\.(book-|lesson-|now-card|quiz|visualizer|viz-)/;

/** Declarations that stop text reflowing: a fixed height, clipping, no wrapping, a wide fixed width, truncation. */
const STOPS_REFLOW =
  /^\s*(height\s*:\s*\d[\d.]*(px|rem|em)|overflow(-[xy])?\s*:\s*(hidden|clip)|white-space\s*:\s*nowrap|(min-)?width\s*:\s*(3[2-9]\d|[4-9]\d\d|\d{4,})px|text-overflow\s*:)/;

/** Each allowed case and why reflow does not apply to it. */
const ALLOWED: [RegExp, string][] = [
  [/^\.book-section td:first-child$/, "a data table's term column; the table scrolls inside itself (exempt)"],
  [/^\.book-section th, \.book-section th code, \.book-section td code$/, "code and headers in a data table (exempt)"],
  [/^\.book-footer \.book-nav-jump select$/, "a chapter picker; its options show the whole names"],
  [/^\.viz-swatch$/, "an 11 px colour swatch, not text"],
];

describe("the reading and the lesson panel reflow", () => {
  const surface = rules(css).filter((r) => TEXT_SURFACE.test(r.selector));

  it("finds the rules (not vacuous)", () => {
    expect(surface.length).toBeGreaterThan(60);
    for (const sel of [".book-content", ".book-section", ".lesson-panel", ".lesson-step-detail"]) {
      expect(
        surface.some((r) => r.selector === sel),
        sel,
      ).toBe(true);
    }
  });

  it("no text rule fixes a height, clips, refuses to wrap or is wider than 320 px, except where WCAG exempts it", () => {
    const found: string[] = [];
    for (const r of surface) {
      for (const decl of r.body.split(";")) {
        if (!STOPS_REFLOW.test(decl)) continue;
        if (ALLOWED.some(([sel]) => sel.test(r.selector))) continue;
        found.push(`${r.selector} { ${decl.trim()} }`);
      }
    }
    expect(found, found.join("\n")).toEqual([]);
  });

  it("long words, file names and commands wrap in the reading and the lesson", () => {
    const body = (sel: string) =>
      surface
        .filter((r) => r.selector === sel)
        .map((r) => r.body)
        .join(";");
    for (const sel of [".book-content", ".book-section", ".lesson-panel", ".now-card-chip code"]) {
      expect(body(sel), sel).toMatch(/overflow-wrap:\s*anywhere/);
    }
    // A run button and the step's parts never grow past the panel.
    expect(body(".now-card-chip")).toMatch(/max-width:\s*100%/);
    expect(body(".lesson-step-detail > *")).toMatch(/max-width:\s*100%/);
    // Code blocks and tables scroll inside themselves rather than widening the column.
    expect(body(".book-section pre")).toMatch(/overflow-x:\s*auto/);
    expect(
      surface
        .filter((r) => r.selector === ".book-section table")
        .map((r) => r.body)
        .join(";"),
    ).toMatch(/overflow-x:\s*auto/);
  });

  it("text spacing is never fixed with !important, so a reader's overrides apply", () => {
    const found = surface.flatMap((r) =>
      r.body
        .split(";")
        .filter((d) => /^\s*(line-height|letter-spacing|word-spacing)\s*:.*!important/.test(d))
        .map((d) => `${r.selector} { ${d.trim()} }`),
    );
    expect(found).toEqual([]);
  });
});

/** The body of the one `@media (max-width: …px)` block that stacks the columns, and its width. */
function narrowBlock(text: string): { px: number; rules: Rule[] } {
  const m = text.match(/@media \(max-width: (\d+)px\) \{\s*\/\* The window keeps its height/);
  if (!m || m.index === undefined) return { px: 0, rules: [] };
  // The block ends at the brace that closes the media query: count braces from its opening one.
  const open = text.indexOf("{", m.index);
  let depth = 0;
  let end = open;
  for (let i = open; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}" && --depth === 0) {
      end = i;
      break;
    }
  }
  return { px: Number(m[1]), rules: rules(text.slice(open + 1, end)) };
}

describe("a narrow window stacks its columns (WCAG 1.4.10 for the whole window)", () => {
  const { px, rules: narrow } = narrowBlock(css);
  const body = (sel: string) =>
    narrow
      .filter((r) => r.selector === sel)
      .map((r) => r.body)
      .join(";");

  it("has one breakpoint, above 320 px and below a laptop's window", () => {
    // 320 CSS px is a 1280 px window at 400%; 640 px is the same window at 200%. Both must stack.
    expect(px).toBeGreaterThanOrEqual(640);
    expect(px).toBeLessThan(900);
    expect(narrow.length).toBeGreaterThan(8);
  });

  it("lays the three columns one above the other, each the window's width, in reading order", () => {
    expect(body(".main-layout")).toMatch(/flex-direction:\s*column/);
    // The widths come from the dividers as inline styles, so only !important overrides them.
    const col = body(".main-layout > .panel-column");
    expect(col).toMatch(/width:\s*100% !important/);
    expect(col).toMatch(/flex:\s*0 0 auto !important/);
    expect(col).toMatch(/height:\s*auto/);
    // No order or reversal: the DOM order (reading, editor with terminal, lesson) is the order on screen and in Tab.
    expect(narrow.some((r) => /\border\s*:|row-reverse|column-reverse/.test(r.body))).toBe(false);
    const order = ["Learning materials panel", "Workspace column", "Help and mentor panel"].map((l) =>
      appSrc.indexOf(l),
    );
    expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1]))).toBe(true);
  });

  it("scrolls the window up and down only, and hides the column dividers that have nothing to resize", () => {
    const container = body(".app-container");
    expect(container).toMatch(/overflow-y:\s*auto/);
    expect(container).toMatch(/overflow-x:\s*hidden/);
    expect(body(".main-layout > .divider-vertical")).toMatch(/display:\s*none/);
    // The editor with the terminal keeps a height of its own to share between them.
    expect(body(".main-layout > .panel-column.middle-column")).toMatch(/height:\s*max\(\d+rem, \d+vh\)/);
  });

  it("wraps the top bar, the toolbar and the terminal's tabs rather than running past the right edge", () => {
    expect(body(".top-bar-left")).toMatch(/flex-wrap:\s*wrap/);
    expect(body(".toolbar-group, .terminal-tabs-row, .terminal-tablist")).toMatch(/flex-wrap:\s*wrap/);
    expect(body(".terminal-header > div")).toMatch(/flex-wrap:\s*wrap/);
    expect(body(".terminal-input")).toMatch(/min-width:\s*0/);
  });

  it("reaches each stacked column from a skip link, and brings a column's top into view", () => {
    for (const label of ["Skip to the reading", "Skip to the editor", "Skip to the terminal", "Skip to the lesson"]) {
      expect(skipSrc).toContain(label);
    }
    expect(skipSrc).toMatch(/scrollIntoView\?\.\(\{ block: "start" \}\)/);
  });
});
