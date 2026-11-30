import { describe, it, expect } from "vitest";
import components from "./component-sources";

/**
 * Accessible-name and live-region hygiene, as a gate over the component sources.
 *
 * WHY A GATE AND NOT A FIX. Unlike the contrast claim — which was asserted and false — this one was
 * asserted and TRUE. A live audit of the rendered DOM across all three tabs, the Delete-My-Data
 * dialog, the export disclosure flow and the file-tree overlay found **zero** unnamed interactive
 * elements. So the value here is not repair; it is keeping a good state good. The contrast work in
 * this same directory is the argument: hand-verified accessibility decays silently, and the decay is
 * only ever noticed by someone who depends on it.
 *
 * WHAT IT CHECKS
 *
 *  1. **Every interactive element has a name.** The regression this actually catches is the
 *     icon-only button — `<button onClick={…}>✕</button>` — which looks fine and is unusable.
 *  2. **Panels whose content arrives asynchronously announce it.** Added because the Guided Path
 *     swap to the native kernel introduced exactly this defect: routing moved behind an await, so
 *     the load and every step advance resolved after the interaction and a screen reader was told
 *     nothing. Found by auditing the DOM for live regions, not by reading the diff.
 *
 * WHY SOURCE ANALYSIS RATHER THAN A RENDERED TREE. Rendering would need jsdom + testing-library +
 * axe — a large dev-dependency addition to a product that ships offline and gates on license
 * audits. The trade is deliberate and it has a cost: this sees JSX, not computed accessible names,
 * so it can be fooled by indirection (a name passed through a prop, a wrapper component). It
 * therefore complements the live browser audit rather than replacing it; the audit establishes
 * truth, this prevents the cheap regressions between audits.
 */

/** JSX tags that are interactive by default and therefore need a name. */
const INTERACTIVE_TAGS = ["button", "select", "textarea", "a"];

/** An element opts into interactivity with these roles. */
const INTERACTIVE_ROLES = ["button", "link", "tab", "checkbox", "menuitem", "switch"];

interface Element {
  file: string;
  tag: string;
  /** The opening tag's raw source, attributes included. */
  source: string;
  /** Text between the open and close tags, when the element is not self-closing. */
  inner: string;
}

/**
 * Find the index just past a JSX opening tag that starts at `start`.
 *
 * A regex cannot do this, and the first version of this gate proved it: `<input onChange={(e) =>
 * …}>` contains a `>` inside an arrow function, so `[^>]*?` ended the tag early, the `aria-label`
 * that followed was never seen, and the gate reported three unnamed inputs that a live DOM audit had
 * already shown to be correctly named. A gate that disagrees with reality is worse than no gate — it
 * teaches everyone to ignore it — so the tag end is found by scanning, tracking brace depth and
 * quoting exactly as JSX does.
 */
function tagEnd(src: string, start: number): { end: number; selfClosing: boolean } {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      if (c === quote && src[i - 1] !== "\\") quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") depth--;
    // Only a `>` at attribute level closes the tag; inside `{…}` it is JavaScript.
    else if (c === ">" && depth === 0) {
      return { end: i + 1, selfClosing: src[i - 1] === "/" };
    }
  }
  return { end: src.length, selfClosing: false };
}

/**
 * Opening JSX tags of interest, with their attribute text and immediate inner content.
 *
 * Not a full JSX parser — adding one to check a property this simple is a dependency for nothing —
 * but the tag boundary IS scanned correctly (see `tagEnd`). Inner content is captured to the
 * matching close tag name, so nested children are only partially seen; `hasName` therefore treats
 * ANY inner content, expressions included, as a possible name and errs toward passing. Missing an
 * exotic case is acceptable; crying wolf is not.
 */
function elements(file: string, src: string): Element[] {
  const out: Element[] = [];
  const tags = [...INTERACTIVE_TAGS, "input", "div", "span", "li"];
  const opener = new RegExp(`<(${tags.join("|")})(?=[\\s/>])`, "g");

  for (const m of src.matchAll(opener)) {
    const tag = m[1];
    const { end, selfClosing } = tagEnd(src, m.index!);
    const source = src.slice(m.index!, end);
    const attrs = source.slice(tag.length + 1);

    let inner = "";
    if (!selfClosing) {
      const close = src.indexOf(`</${tag}>`, end);
      if (close > 0) inner = src.slice(end, close);
    }

    const isTag = INTERACTIVE_TAGS.includes(tag);
    const role = attrs.match(/role=["']([\w-]+)["']/)?.[1];
    const hasRole = role !== undefined && INTERACTIVE_ROLES.includes(role);
    const isInput = tag === "input" && !/type=["']hidden["']/.test(attrs);
    if (isTag || hasRole || isInput) out.push({ file, tag, source, inner });
  }
  return out;
}

/** Does this element carry something a screen reader can announce as its name? */
function hasName(el: Element): boolean {
  const a = el.source;
  if (/aria-label\s*=/.test(a)) return true;
  if (/aria-labelledby\s*=/.test(a)) return true;
  // An input named by a sibling `<label htmlFor>` — the label is elsewhere in the file, so the id
  // is the evidence available here. `hasLabelFor` confirms the counterpart exists.
  if (el.tag === "input" && /\bid=/.test(a)) return true;
  // Inner text, or an expression that renders text. Deliberately permissive: see `elements`.
  if (el.inner.trim().length > 0) return true;
  return false;
}

/** For every `<input id=…>` claiming a label, the `htmlFor` counterpart must exist in the file. */
function labelledInputsHaveLabels(file: string, src: string): string[] {
  const problems: string[] = [];
  for (const el of elements(file, src)) {
    if (el.tag !== "input") continue;
    if (/aria-label(ledby)?\s*=/.test(el.source)) continue;
    const idAttr = el.source.match(/\bid=\{?[`"']([^`"'}]+)/)?.[1];
    if (!idAttr) continue;
    // Template ids (`chk-${step.id}`) become a prefix match; a literal id must match exactly.
    const prefix = idAttr.split("$")[0];
    if (!src.includes("htmlFor")) {
      problems.push(`${file}: <input id="${idAttr}"> relies on a label, but the file has no htmlFor`);
      continue;
    }
    if (prefix && !new RegExp(`htmlFor=\\{?[\`"']${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(src)) {
      problems.push(`${file}: <input id="${idAttr}"> has no matching htmlFor`);
    }
  }
  return problems;
}

describe("every interactive element can be announced", () => {
  it("has an accessible name in every component", () => {
    const unnamed: string[] = [];
    for (const [file, src] of Object.entries(components)) {
      for (const el of elements(file, src)) {
        if (!hasName(el)) {
          unnamed.push(`${file}: <${el.tag}> with no name — ${el.source.slice(0, 90)}`);
        }
      }
    }
    expect(unnamed).toEqual([]);
  });

  it("does not rely on a label that is not there", () => {
    const problems = Object.entries(components).flatMap(([f, s]) => labelledInputsHaveLabels(f, s));
    expect(problems).toEqual([]);
  });

  it("is not vacuous — it actually found and graded the interactive elements", () => {
    // A source gate that silently matches nothing passes forever. The app has dozens of controls;
    // if this count collapses, the pattern has stopped working rather than the app having improved.
    const total = Object.entries(components).reduce((n, [f, s]) => n + elements(f, s).length, 0);
    expect(total).toBeGreaterThan(25);
    expect(Object.keys(components).length).toBeGreaterThan(4);
  });

  it("catches an icon-only button, which is the regression that actually happens", () => {
    // Proven fallible: the gate must reject the thing it exists to reject.
    const bad = elements("fake.tsx", `<button onClick={x} className="close" />`);
    expect(bad).toHaveLength(1);
    expect(hasName(bad[0])).toBe(false);
    // …and must accept the labelled equivalent, or it would just be noise.
    const good = elements("fake.tsx", `<button aria-label="Close" onClick={x} />`);
    expect(hasName(good[0])).toBe(true);
  });
});

describe("headings and names stay where a screen reader expects them", () => {
  it("never puts a heading inside a button", () => {
    // A heading inside a button is flattened into the button's name and lost from the outline; the
    // lesson title used to sit inside its toggle. The heading holds the button instead.
    const problems = Object.entries(components).flatMap(([file, src]) =>
      elements(file, src)
        .filter((el) => el.tag === "button" && /<h[1-6]\b/.test(el.inner))
        .map(() => `${file}: a heading inside a <button>`),
    );
    expect(problems).toEqual([]);
  });

  it("gives the window one h1, outside the crash screen", () => {
    const h1s = Object.entries(components)
      .filter(([file]) => file !== "ErrorBoundary.tsx")
      .flatMap(([file, src]) => (src.match(/<h1\b/g) ?? []).map(() => file));
    expect(h1s).toEqual(["TopBar.tsx"]);
  });

  it("keeps the ▶ glyph out of a run chip's name", () => {
    // The chip's name is the command; a bare ▶ before it is read as "play" or "black right-pointing triangle".
    for (const file of ["LessonPanel.tsx", "FlowLab.tsx"]) {
      const src = components[file];
      expect(src, `${file} is scanned`).toBeTruthy();
      expect(src).not.toMatch(/^\s*▶ /m);
      expect(src).toContain('<span aria-hidden="true">▶ </span>');
    }
  });
});

describe("asynchronous state is announced, not silent", () => {
  it("the lesson panel's progress region is live", () => {
    // The lesson's steps and the learner's position now arrive from the flow kernel behind an
    // await. Without a live region the advance is invisible to a screen reader — the defect the
    // async swap introduced. Pinned here so the next refactor cannot quietly undo it.
    const src = components["LessonPanel.tsx"];
    expect(src, "LessonPanel.tsx must be among the scanned sources").toBeTruthy();
    expect(src).toMatch(/aria-live=["']polite["']/);
    expect(src).toMatch(/role=["']status["']/);
    // It must announce WHERE the lesson moved to, not only a task count.
    expect(src).toContain("current.title");
    // And it must distinguish "still loading" from "a lesson with no steps".
    expect(src).toMatch(/Loading the lesson/);
  });

  it("the mentor announces replies politely", () => {
    // Already true before this gate; asserted so it stays true. The mentor is the other surface
    // whose content arrives asynchronously.
    expect(components["MentorPanel.tsx"]).toMatch(/aria-live/);
  });
});
