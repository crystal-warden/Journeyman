import { describe, expect, it } from "vitest";
import css from "../index.css?raw";

// The editor's caret blinks by a CSS animation (CodeMirror), the terminal input's by the browser. Each blink is a frame:
// on a computer with no GPU a quarter of a core at rest (floor VM, 2026-11-06). A person who asks for reduced motion,
// in the system or in the app's own setting, gets a steady caret: every animation runs once and ends, and a blink
// that ends leaves the caret drawn. A blurred editor does not blink at all (CodeMirror animates only `.cm-focused`).
describe("the caret does not blink for a person who asked for reduced motion", () => {
  const ends = (block: string) =>
    /animation-iteration-count:\s*1\s*!important/.test(block) &&
    /animation-duration:\s*0\.01ms\s*!important/.test(block);

  it("every animation runs once and ends under the system setting", () => {
    const media = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(css.includes("@media (prefers-reduced-motion: reduce)")).toBe(true);
    expect(ends(media.slice(0, media.indexOf("}\n}") + 3))).toBe(true);
  });

  it("and under the app's own setting", () => {
    const at = css.indexOf(".reduced-motion-active *");
    expect(at).toBeGreaterThan(0);
    expect(ends(css.slice(at, css.indexOf("}", at) + 1))).toBe(true);
  });
});
