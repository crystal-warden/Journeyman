import { describe, it, expect } from "vitest";
import cssRaw from "../index.css?raw";

/**
 * Card & Panel Boundary Overflow Gate.
 *
 * JSDOM cannot perform layout calculation, so this test inspects the stylesheet directly
 * to guarantee that every text-holding card, panel, list item, modal, tab, and status bar
 * carries `min-width: 0` and/or `overflow-wrap: anywhere` (or `overflow-x: auto` / `flex-shrink: 0`).
 *
 * This prevents unbreakable tokens (e.g., long gate test names like
 * `gate_ch06_r1b_damaged_cartons_go_to_hold`) from expanding flex/grid columns wider than their cards.
 */

const css: string = cssRaw;

interface BoundaryRuleExpectation {
  selector: string;
  expectedProperties: string[];
  purpose: string;
}

const FIXED_BOUND_RULES: BoundaryRuleExpectation[] = [
  {
    selector: ".step-content",
    expectedProperties: ["min-width: 0", "overflow-wrap: anywhere"],
    purpose: "guided step text column shrinking to card width",
  },
  {
    selector: ".step-card",
    expectedProperties: ["min-width: 0"],
    purpose: "guided step card outer flex boundary",
  },
  {
    selector: ".step-title",
    expectedProperties: ["min-width: 0", "overflow-wrap: anywhere"],
    purpose: "step title flex container text wrapping",
  },
  {
    selector: ".step-badge",
    expectedProperties: ["flex-shrink: 0"],
    purpose: "step status badge preventing collapse",
  },
  {
    selector: ".step-desc",
    expectedProperties: ["overflow-wrap: anywhere"],
    purpose: "step description inline code / markdown wrapping",
  },
  {
    selector: ".guided-container",
    expectedProperties: ["min-width: 0"],
    purpose: "guided path top container",
  },
  {
    selector: ".guided-title",
    expectedProperties: ["overflow-wrap: anywhere"],
    purpose: "guided path title long text wrapping",
  },
  {
    selector: ".guided-desc",
    expectedProperties: ["overflow-wrap: anywhere"],
    purpose: "guided path description wrapping",
  },
  {
    selector: ".detour-suggestions",
    expectedProperties: ["min-width: 0", "overflow-wrap: anywhere"],
    purpose: "detour suggestions container bounds",
  },
  {
    selector: ".detour-take",
    expectedProperties: ["overflow-wrap: anywhere"],
    purpose: "detour action button text wrapping",
  },
  {
    selector: ".detour-content",
    expectedProperties: ["overflow-wrap: anywhere"],
    purpose: "detour detail text wrapping",
  },
  {
    selector: ".chat-message",
    expectedProperties: ["min-width: 0", "overflow-wrap: anywhere"],
    purpose: "mentor chat message bubbles staying inside panel",
  },
  {
    selector: ".chat-message-citation",
    expectedProperties: ["min-width: 0", "overflow-wrap: anywhere"],
    purpose: "mentor citation text wrapping",
  },
  {
    selector: ".chat-input",
    expectedProperties: ["min-width: 0"],
    purpose: "mentor chat input shrinking so Send button stays inside at 800px window width",
  },
  {
    selector: ".chat-source-link",
    expectedProperties: ["overflow-wrap: anywhere"],
    purpose: "mentor book citation source link text wrapping",
  },
  {
    selector: ".chat-source-excerpt blockquote",
    expectedProperties: ["overflow-wrap: anywhere"],
    purpose: "mentor citation excerpt quote text wrapping",
  },
  {
    selector: ".book-content",
    expectedProperties: ["min-width: 0", "overflow-wrap: anywhere"],
    purpose: "reader panel and practice record root container bounds",
  },
  {
    selector: ".book-title",
    expectedProperties: ["overflow-wrap: anywhere"],
    purpose: "reader book title text wrapping",
  },
  {
    selector: ".book-section",
    expectedProperties: ["overflow-wrap: anywhere"],
    purpose: "reader prose text wrapping",
  },
  {
    selector: ".book-section code",
    expectedProperties: ["overflow-wrap: anywhere"],
    purpose: "reader prose inline code symbol wrapping",
  },
  {
    selector: ".filetree-container",
    expectedProperties: ["min-width: 0"],
    purpose: "file tree explorer container bounds",
  },
  {
    selector: ".filetree-node",
    expectedProperties: ["min-width: 0", "overflow-wrap: anywhere"],
    purpose: "file tree item row bounds for long file names",
  },
  {
    selector: ".ide-container",
    expectedProperties: ["min-width: 0"],
    purpose: "IDE editor panel container bounds",
  },
  {
    selector: ".ide-tabs",
    expectedProperties: ["min-width: 0"],
    purpose: "IDE tab bar container flex bounds",
  },
  {
    selector: ".ide-tab",
    expectedProperties: ["min-width: 0"],
    purpose: "individual editor tab item bounds",
  },
  {
    selector: ".ide-statusbar",
    expectedProperties: ["min-width: 0"],
    purpose: "IDE status bar container bounds",
  },
  {
    selector: ".ide-statusbar-item",
    expectedProperties: ["min-width: 0"],
    purpose: "IDE status bar item bounds",
  },
  {
    selector: ".cmdpal",
    expectedProperties: ["min-width: 0"],
    purpose: "command palette modal dialog container bounds",
  },
  {
    selector: ".cmdpal-input",
    expectedProperties: ["min-width: 0"],
    purpose: "command palette search input bounds",
  },
  {
    selector: ".cmdpal-option",
    expectedProperties: ["min-width: 0"],
    purpose: "command palette item row bounds",
  },
  {
    selector: ".cmdpal-option-title",
    expectedProperties: ["min-width: 0", "overflow-wrap: anywhere"],
    purpose: "command palette item title text wrapping",
  },
  {
    selector: ".cmdpal-option-hint",
    expectedProperties: ["flex-shrink: 0"],
    purpose: "command palette item shortcut hint non-squishing",
  },
  {
    selector: ".errxlate",
    expectedProperties: ["min-width: 0", "overflow-wrap: anywhere"],
    purpose: "compiler error translation card container bounds",
  },
  {
    selector: ".errxlate-title",
    expectedProperties: ["min-width: 0", "overflow-wrap: anywhere"],
    purpose: "error translation title flex row text wrapping",
  },
  {
    selector: ".errxlate-code",
    expectedProperties: ["overflow-wrap: anywhere"],
    purpose: "error code badge wrapping",
  },
  {
    selector: ".errxlate-plain",
    expectedProperties: ["overflow-wrap: anywhere"],
    purpose: "error translation plain text explanation wrapping",
  },
  {
    selector: ".errxlate-fix",
    expectedProperties: ["overflow-wrap: anywhere"],
    purpose: "error translation fix recommendation text wrapping",
  },
  {
    selector: ".library-grid",
    expectedProperties: ["min-width: 0"],
    purpose: "library pack grid bounds",
  },
  {
    selector: ".library-card",
    expectedProperties: ["min-width: 0", "overflow-wrap: anywhere"],
    purpose: "library pack card container bounds",
  },
  {
    selector: ".library-card-header",
    expectedProperties: ["min-width: 0"],
    purpose: "library pack card header flex row bounds",
  },
  {
    selector: ".library-card-title",
    expectedProperties: ["min-width: 0", "overflow-wrap: anywhere"],
    purpose: "library pack card title text wrapping",
  },
  {
    selector: ".library-badge",
    expectedProperties: ["flex-shrink: 0"],
    purpose: "library badge non-squishing flex item",
  },
  {
    selector: ".library-card-desc",
    expectedProperties: ["overflow-wrap: anywhere"],
    purpose: "library pack card description text wrapping",
  },
  {
    selector: ".modal-content",
    expectedProperties: ["min-width: 0"],
    purpose: "modal dialog content container bounds",
  },
  {
    selector: ".modal-header",
    expectedProperties: ["min-width: 0"],
    purpose: "modal header flex row bounds",
  },
  {
    selector: ".modal-body",
    expectedProperties: ["min-width: 0", "overflow-wrap: anywhere"],
    purpose: "modal body text wrapping bounds",
  },
  {
    selector: ".modal-footer",
    expectedProperties: ["flex-wrap: wrap"],
    purpose: "modal action buttons wrapping on narrow viewports",
  },
  {
    selector: ".downloader-card",
    expectedProperties: ["min-width: 0", "overflow-wrap: anywhere"],
    purpose: "model downloader overlay card bounds",
  },
  {
    selector: ".top-bar-left",
    expectedProperties: ["min-width: 0"],
    purpose: "top bar left flex row container bounds",
  },
  {
    selector: ".top-bar-center",
    expectedProperties: ["min-width: 0"],
    purpose: "top bar center flex row container bounds",
  },
  {
    selector: ".top-bar-right",
    expectedProperties: ["min-width: 0"],
    purpose: "top bar right flex row container bounds",
  },
];

function getCssBlock(cssContent: string, selector: string): string | null {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp(`${escapedSelector}\\s*\\{([^}]+)\\}`, "g");
  let match;
  const blocks: string[] = [];
  while ((match = regex.exec(cssContent)) !== null) {
    blocks.push(match[1]);
  }
  return blocks.length > 0 ? blocks.join("\n") : null;
}

describe("Card & Panel Boundary Overflow Gate", () => {
  it("contains all registered inventory rules in stylesheet", () => {
    expect(FIXED_BOUND_RULES.length).toBeGreaterThanOrEqual(40);
  });

  for (const rule of FIXED_BOUND_RULES) {
    it(`[${rule.selector}]: carries expected properties (${rule.purpose})`, () => {
      const block = getCssBlock(css, rule.selector);
      expect(block, `Selector "${rule.selector}" not found in index.css`).not.toBeNull();

      for (const prop of rule.expectedProperties) {
        expect(block, `Selector "${rule.selector}" missing property "${prop}" for ${rule.purpose}`).toContain(prop);
      }
    });
  }
});
