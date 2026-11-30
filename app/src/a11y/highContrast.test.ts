import { describe, it, expect } from "vitest";
import indexCss from "../index.css?raw";
import hcCss from "../highContrast.css?raw";
import mainSrc from "../main.tsx?raw";

/** The rules themselves cannot be rendered here (no layout), so this holds the contract in place. */
describe("high contrast and focus", () => {
  it("is loaded after the main stylesheet so it wins ties", () => {
    expect(mainSrc.indexOf('"./index.css"')).toBeGreaterThan(-1);
    expect(mainSrc.indexOf('"./highContrast.css"')).toBeGreaterThan(mainSrc.indexOf('"./index.css"'));
  });

  it("handles forced colours with system colours for focus, selection, badges and dividers", () => {
    expect(hcCss).toContain("@media (forced-colors: active)");
    for (const sel of [
      ".reader-tab.active",
      ".ide-tab.active",
      ".filetree-node.active",
      ".lesson-step-current",
      ".badge",
      ".divider",
    ]) {
      expect(hcCss, sel).toContain(sel);
    }
    for (const colour of ["Highlight", "CanvasText", "ButtonText", "GrayText", "LinkText"])
      expect(hcCss).toContain(colour);
  });

  it("strengthens colours under prefers-contrast", () => {
    expect(hcCss).toContain("@media (prefers-contrast: more)");
    expect(hcCss).toMatch(/:root\.light-mode\s*{[^}]*--border-color/);
  });

  it("never removes the focused editor's outline without replacing it", () => {
    const rule = indexCss.match(/\.editor-wrapper \.cm-editor\.cm-focused\s*{([^}]*)}/)?.[1] ?? "";
    expect(rule).toContain("outline: 2px solid var(--accent-color)");
    expect(rule).toContain("outline-offset: -2px");
  });
});
