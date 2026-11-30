import { describe, it, expect } from "vitest";
import css from "../index.css?raw";
import { AA_NORMAL_TEXT, contrastRatio, parseColor, themeTokens } from "./contrast";

/** The declarations of the first top-level rule for a selector. */
const rule = (selector: string): string => {
  const at = css.indexOf(`\n${selector} {`);
  expect(at, `${selector} rule`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
};

describe("code blocks drawn on the terminal ground", () => {
  it("take the terminal's own ink, never the panel's text colour, which is navy on navy in the light theme", () => {
    // Every rule that paints a surface with --bg-terminal must also set its text from a --term-* token.
    const offenders: string[] = [];
    for (const m of css.matchAll(/(^|\n)([^\n{}@][^{}]*?)\s*\{([^{}]*)\}/g)) {
      const body = m[3];
      if (!/background(-color)?:\s*var\(--bg-terminal\)/.test(body)) continue;
      const color = body.match(/(?:^|[\s;])color:\s*([^;]+);/)?.[1] ?? "";
      if (!/var\(--term-[\w-]+\)/.test(color)) offenders.push(m[2].trim());
    }
    // .checkpoint-values holds spans that set their own --term-name / --term-value ink.
    expect(offenders.filter((s) => s !== ".checkpoint-values")).toEqual([]);
  });

  it("the Stuck panel's failure excerpt reads in --term-text, which is graded on that ground", () => {
    expect(rule(".stuck-excerpt")).toMatch(/color:\s*var\(--term-text\)/);
    for (const sel of [":root", ":root.light-mode"]) {
      const t = themeTokens(css, sel);
      const ratio = contrastRatio(parseColor(t["--term-text"])!.rgb, parseColor(t["--bg-terminal"])!.rgb);
      expect(ratio, `${sel} excerpt text on its ground`).toBeGreaterThanOrEqual(AA_NORMAL_TEXT);
    }
  });
});
