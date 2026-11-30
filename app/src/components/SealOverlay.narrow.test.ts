import { describe, it, expect } from "vitest";
import css from "../index.css?raw";

// The watermark is drawn with inline styles, so only a stylesheet rule can hide it; this holds that rule.
describe("the corner watermark in a narrow window", () => {
  it("is hidden in the stacked, one-column layout", () => {
    const at = css.indexOf("@media (max-width: 700px) {");
    expect(at).toBeGreaterThan(-1);
    const block = css.slice(at, css.indexOf("\n}\n", at));
    expect(block).toMatch(/\.seal-overlay-root\s*\{\s*display:\s*none;/);
  });
});

describe("the corner credit and the app's height", () => {
  it("has its own strip under the app, so it never covers the text at the bottom right", () => {
    expect(css).toMatch(/\.app-container\s*\{[^}]*height:\s*calc\(100vh - var\(--seal-strip, 0px\)\)/);
    expect(css).toMatch(/:root\s*\{\s*--text-weight:\s*400;\s*--seal-strip:\s*20px;/);
  });

  it("gives the strip back when the credit is hidden in the stacked layout", () => {
    const at = css.indexOf("@media (max-width: 700px) {");
    const block = css.slice(at, css.indexOf("\n}\n", at));
    expect(block).toMatch(/:root\s*\{\s*--seal-strip:\s*0px;/);
  });
});
