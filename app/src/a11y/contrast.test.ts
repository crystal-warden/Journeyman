import { describe, it, expect } from "vitest";
import cssRaw from "../index.css?raw";
import hcRaw from "../highContrast.css?raw";
import {
  AA_LARGE_TEXT_OR_UI,
  AA_NORMAL_TEXT,
  AAA_NORMAL_TEXT,
  DECORATIVE_TOKENS,
  type Level,
  contrastRatio,
  failures,
  luminance,
  pairings,
  parseColor,
  extractTokens,
  themeTokens,
  tokenContrast,
  APCA_GOLD_BODY_TEXT,
  APCA_GOLD_OTHER_TEXT,
  APCA_GOLD_UI_OR_LARGE,
  apcaContrast,
  apcaFailures,
  apcaTarget,
  tokenApca,
} from "./contrast";

/**
 * The WCAG-AA claim, as a gate rather than an assertion.
 *
 * WHAT THIS FOUND ON ITS FIRST RUN — recorded because "the app already meets WCAG-AA" was in the
 * project's own feature triage, and it was not true. **18 pairings across the two themes were below
 * AA**, including:
 *
 *   * light-mode `--text-muted` at **2.13:1** on cream — the worst text failure;
 *   * light-mode `--warning-color` at **1.85:1**, which the light theme INHERITED from the dark
 *     palette and which the first version of this gate did not even look at (see `themeTokens`);
 *   * light-mode `--accent-color` at **3.52:1**, under a comment that read "deepened for AA contrast
 *     on cream" — a hand-verified claim that had silently decayed, which is the whole argument for
 *     computing it instead.
 *
 * Every one was fixed by moving the token, never by lowering a threshold. The palette now clears AA
 * with headroom (~4.7:1 where 4.5 is required) so a small future adjustment does not instantly
 * breach the gate.
 *
 * WHAT THIS GATE CANNOT SEE, stated so it is not over-read:
 *
 *   * It grades the PALETTE, not rendered pixels — a component that hardcodes a colour outside the
 *     token system is invisible to it (the terminal's inlined emerald is pinned below precisely
 *     because it is one of those).
 *   * It cannot know real font sizes, so every text pairing is held to the stricter 4.5:1 rather
 *     than claiming the 3:1 large-text allowance.
 *   * Text over images or gradients is out of scope; the app currently has none.
 */

// `?raw` works here only because `test.css: true` is set in vite.config.ts — vitest otherwise
// replaces CSS imports with empty stubs, and every assertion below would pass on an empty string.
// That is not hypothetical: it happened, and the not-vacuous test is what caught it. App code must
// not reach for node:fs (the app tsconfig deliberately excludes node types), so the fix belongs in
// the test runner's config, not in an import that breaks the boundary.
const css: string = cssRaw;

// The light and dark themes are graded at AA; the app's own High Contrast, Basalt, Aurora, Nightshade, Tessera, Pastel Prism and Nishiki themes at AAA (7:1 for text).
const THEMES: [string, string, Level][] = [
  ["dark (default)", ":root", "AA"],
  ["light", ":root.light-mode", "AA"],
  ["high contrast", ":root.high-contrast-mode", "AAA"],
  ["basalt", ":root.basalt-mode", "AAA"],
  ["aurora", ":root.aurora-mode", "AAA"],
  ["nightshade", ":root.nightshade-mode", "AAA"],
  ["pastel-prism", ":root.pastel-prism-mode", "AAA"],
  ["tessera", ":root.tessera-mode", "AAA"],
  ["nishiki", ":root.nishiki-mode", "AAA"],
];

describe("the maths matches WCAG's own reference values", () => {
  it("computes the canonical black/white ratio", () => {
    // WCAG's own example: pure black on pure white is exactly 21:1. If this drifts, every other
    // number in this file is meaningless, so it is checked first.
    const black = parseColor("#000000")!.rgb;
    const white = parseColor("#ffffff")!.rgb;
    expect(contrastRatio(black, white)).toBeCloseTo(21, 5);
    expect(luminance(white)).toBeCloseTo(1, 5);
    expect(luminance(black)).toBeCloseTo(0, 5);
  });

  it("is symmetric, and reports 1:1 for a colour against itself", () => {
    const a = parseColor("#3b9eff")!.rgb;
    const b = parseColor("#14243f")!.rgb;
    expect(contrastRatio(a, b)).toBeCloseTo(contrastRatio(b, a), 10);
    expect(contrastRatio(a, a)).toBeCloseTo(1, 10);
  });

  it("parses the three notations the stylesheet actually uses", () => {
    expect(parseColor("#fff")!.rgb).toEqual({ r: 255, g: 255, b: 255 });
    expect(parseColor("#14243f")!.rgb).toEqual({ r: 20, g: 36, b: 63 });
    const rgba = parseColor("rgba(59, 158, 255, 0.4)")!;
    expect(rgba.rgb).toEqual({ r: 59, g: 158, b: 255 });
    expect(rgba.alpha).toBeCloseTo(0.4, 5);
  });

  it("composites alpha rather than grading a translucent value in isolation", () => {
    // Half-transparent white over black is mid-grey, whose contrast with black is far below the
    // 21:1 that grading the raw white would have reported.
    const over = tokenContrast("rgba(255,255,255,0.5)", "#000000")!;
    expect(over).toBeGreaterThan(1);
    expect(over).toBeLessThan(21);
  });
});

describe("every shipped theme meets its level: AA for light and dark, AAA for High Contrast, Basalt, Aurora, Nightshade, Tessera, Pastel Prism and Nishiki", () => {
  for (const [name, selector, level] of THEMES) {
    it(`${name}: every rendered pairing clears its level`, () => {
      const tokens = themeTokens(css, selector);
      const bad = failures(tokens, level);
      // The message carries every failure with its measured ratio, so a red gate is directly
      // actionable instead of prompting a re-derivation.
      expect(bad.map((f) => `${f.what}: ${f.ratio.toFixed(2)}:1 (needs ${f.min}) — ${f.fg} on ${f.bg}`)).toEqual([]);
    });

    it(`${name}: the gate is not vacuous — it graded a real, complete pairing set`, () => {
      // A gate that silently grades nothing passes forever. This pins that every pairing resolved
      // to real colours and that the set covers the surfaces the app renders.
      const tokens = themeTokens(css, selector);
      const set = pairings(tokens, level);
      expect(set.length).toBeGreaterThanOrEqual(25);
      for (const p of set) {
        expect(tokenContrast(p.fg, p.bg), `unparseable pairing "${p.what}" (${p.fg} on ${p.bg})`).not.toBeNull();
      }
      // …and that inheritance is modelled: a token the light theme never declares must still appear.
      expect(tokens["--bg-terminal"]).toBeTruthy();
      expect(tokens["--warning-color"]).toBeTruthy();
    });
  }

  it("holds text to the stricter level, never the large-text allowance", () => {
    // 3:1 is only claimed for the focus indicator (SC 1.4.11). Any text pairing quietly relaxed to
    // 3:1 would be a weakening of the claim, so the levels are asserted structurally.
    for (const [, selector, level] of THEMES) {
      for (const p of pairings(themeTokens(css, selector), level)) {
        const expected =
          p.what.startsWith("focus ring") || p.what.startsWith("graphic: ")
            ? AA_LARGE_TEXT_OR_UI
            : level === "AAA"
              ? AAA_NORMAL_TEXT
              : AA_NORMAL_TEXT;
        expect(p.min, `wrong level for "${p.what}"`).toBe(expected);
      }
    }
  });
});

describe("the High Contrast theme", () => {
  const own = extractTokens(css, ":root.high-contrast-mode");

  it("declares every colour token itself, so nothing is inherited from the dark palette", () => {
    const dark = extractTokens(css, ":root");
    const missing = Object.keys(dark).filter(
      (k) => !k.startsWith("--font-") && k !== "--base-font-size" && !(k in own),
    );
    expect(missing).toEqual([]);
  });

  it("is near-black with white text and a yellow focus ring", () => {
    expect(own["--text-primary"]).toBe("#ffffff");
    expect(own["--accent-color"]).toBe("#ffff00");
    for (const ground of ["--bg-main", "--bg-panel", "--bg-editor"]) {
      expect(tokenContrast("#000000", own[ground])!, ground).toBeLessThan(1.1);
    }
  });

  it("grades its control and panel edges and its syntax colours, at AAA", () => {
    const graded = pairings(themeTokens(css, ":root.high-contrast-mode"), "AAA");
    expect(graded.filter((p) => p.what.startsWith("graphic: control and panel edge")).length).toBe(5);
    expect(graded.filter((p) => p.what.startsWith("syntax ")).length).toBe(12);
    expect(graded.find((p) => p.what === "primary text on panel")?.min).toBe(AAA_NORMAL_TEXT);
  });

  it("the gate fails a High Contrast palette that clears AA but not AAA", () => {
    // #8a8a8a on black is about 6:1: AA passes it, AAA must not.
    const tokens = { ...themeTokens(css, ":root.high-contrast-mode"), "--text-muted": "#8a8a8a" };
    expect(failures(tokens, "AA").some((f) => f.what.startsWith("muted text"))).toBe(false);
    expect(failures(tokens, "AAA").some((f) => f.what.startsWith("muted text"))).toBe(true);
  });
});

describe("the Basalt theme", () => {
  const own = extractTokens(css, ":root.basalt-mode");

  it("declares every colour token itself, the syntax colours included, so nothing is inherited", () => {
    const dark = extractTokens(css, ":root");
    const hc = extractTokens(css, ":root.high-contrast-mode");
    const missing = [...Object.keys(dark), ...Object.keys(hc)].filter(
      (k) => !k.startsWith("--font-") && k !== "--base-font-size" && !(k in own),
    );
    expect(missing).toEqual([]);
  });

  it("uses the stone and gem colours", () => {
    expect([
      own["--bg-main"],
      own["--bg-panel"],
      own["--bg-editor"],
      own["--bg-terminal"],
      own["--bg-hover"],
      own["--bg-active"],
    ])
      // Darkened 2026-10-30, the text left as it was.
      .toEqual(["#131210", "#0b0a09", "#0b0a09", "#0b0a09", "#1b1a17", "#252220"]);
    expect([own["--text-primary"], own["--text-secondary"], own["--text-muted"]]).toEqual([
      "#efeadf",
      "#ddd6c8",
      "#c9c1b2",
    ]);
    expect([own["--accent-color"], own["--success-color"], own["--error-color"], own["--warning-color"]]).toEqual([
      "#ffe45c",
      "#3ddc84",
      "#ffa3b3",
      "#ffb547",
    ]);
    expect([
      own["--tag-color"],
      own["--tier-event"],
      own["--tier-semantic"],
      own["--term-name"],
      own["--border-color"],
    ]).toEqual(["#d9a6ff", "#d9a6ff", "#8fb8ff", "#6fe3e3", "#9c9384"]);
    expect([own["--button-fill"], own["--on-button"]]).toEqual(["#3ddc84", "#1b1a18"]);
    // The emerald button with its basalt label, at 9.8:1.
    expect(tokenContrast(own["--on-button"], own["--button-fill"])!).toBeCloseTo(9.75, 1);
  });

  it("leaves the High Contrast theme's own colours as they were", () => {
    const hc = extractTokens(css, ":root.high-contrast-mode");
    expect([hc["--bg-main"], hc["--text-primary"], hc["--accent-color"], hc["--button-fill"]]).toEqual([
      "#0a0a0a",
      "#ffffff",
      "#ffff00",
      "#000000",
    ]);
  });

  it("grades its control and panel edges, its syntax colours and its tags, at AAA", () => {
    const graded = pairings(themeTokens(css, ":root.basalt-mode"), "AAA");
    expect(graded.filter((p) => p.what.startsWith("graphic: control and panel edge")).length).toBe(5);
    expect(graded.filter((p) => p.what.startsWith("syntax ")).length).toBe(12);
    expect(graded.find((p) => p.what === "tag text on its tint over the main background")?.min).toBe(AAA_NORMAL_TEXT);
  });

  it("the gate fails a Basalt palette that clears AA but not AAA", () => {
    // A darker sapphire as a code name clears AA on the selected row but not AAA.
    const tokens = { ...themeTokens(css, ":root.basalt-mode"), "--code-name": "#7a9fe0" };
    expect(failures(tokens, "AA").some((f) => f.what.startsWith("code name"))).toBe(false);
    expect(failures(tokens, "AAA").some((f) => f.what.startsWith("code name"))).toBe(true);
  });
});

describe("the Aurora theme", () => {
  const own = extractTokens(css, ":root.aurora-mode");

  it("declares every colour token itself, the syntax colours included, so nothing is inherited", () => {
    const dark = extractTokens(css, ":root");
    const hc = extractTokens(css, ":root.high-contrast-mode");
    const missing = [...Object.keys(dark), ...Object.keys(hc)].filter(
      (k) => !k.startsWith("--font-") && k !== "--base-font-size" && !(k in own),
    );
    expect(missing).toEqual([]);
  });

  it("uses the indigo night and the aurora's colours", () => {
    expect([
      own["--bg-main"],
      own["--bg-panel"],
      own["--bg-editor"],
      own["--bg-terminal"],
      own["--bg-hover"],
      own["--bg-active"],
    ]).toEqual(["#141130", "#0d0b20", "#0d0b20", "#0d0b20", "#1d1a3c", "#262245"]);
    expect([own["--text-primary"], own["--text-secondary"], own["--text-muted"]]).toEqual([
      "#f2f3ff",
      "#d6d9f5",
      "#cccfeb",
    ]);
    expect([own["--accent-color"], own["--success-color"], own["--error-color"], own["--warning-color"]]).toEqual([
      "#5ee6ff",
      "#5df0a0",
      "#ffc2e6",
      "#ffd166",
    ]);
    expect([
      own["--tag-color"],
      own["--tier-event"],
      own["--tier-semantic"],
      own["--tier-error"],
      own["--border-color"],
    ]).toEqual(["#dfc6ff", "#d4b3ff", "#8ec5ff", "#ff9ad5", "#b6b3dc"]);
    expect([own["--button-fill"], own["--on-button"]]).toEqual(["#5ee6ff", "#0d0b20"]);
    // The cyan button with its indigo label, at 13.1:1.
    expect(tokenContrast(own["--on-button"], own["--button-fill"])!).toBeCloseTo(13.1, 1);
  });

  it("leaves the High Contrast and Basalt themes' own colours as they were", () => {
    const hc = extractTokens(css, ":root.high-contrast-mode");
    expect([hc["--bg-main"], hc["--text-primary"], hc["--accent-color"], hc["--button-fill"]]).toEqual([
      "#0a0a0a",
      "#ffffff",
      "#ffff00",
      "#000000",
    ]);
    const basalt = extractTokens(css, ":root.basalt-mode");
    expect([basalt["--bg-main"], basalt["--text-primary"], basalt["--accent-color"], basalt["--button-fill"]]).toEqual([
      "#131210",
      "#efeadf",
      "#ffe45c",
      "#3ddc84",
    ]);
  });

  it("grades its control and panel edges, its syntax colours and its tags, at AAA", () => {
    const graded = pairings(themeTokens(css, ":root.aurora-mode"), "AAA");
    expect(graded.filter((p) => p.what.startsWith("graphic: control and panel edge")).length).toBe(5);
    expect(graded.filter((p) => p.what.startsWith("syntax ")).length).toBe(12);
    expect(graded.find((p) => p.what === "tag text on its tint over the main background")?.min).toBe(AAA_NORMAL_TEXT);
  });

  it("keeps every text pairing above 9:1, well clear of the AAA line, so a small adjustment cannot tip one under", () => {
    // The theme is designed to APCA Lc 75 for text, which on these grounds lands every text pairing near 9:1 or higher.
    const tokens = themeTokens(css, ":root.aurora-mode");
    const text = pairings(tokens, "AAA").filter((p) => p.min === AAA_NORMAL_TEXT);
    expect(text.length).toBeGreaterThan(60);
    for (const p of text) expect(tokenContrast(p.fg, p.bg)!, p.what).toBeGreaterThanOrEqual(9);
  });

  it("the gate fails an Aurora palette that clears AA but not AAA", () => {
    // The error tier's deeper magenta, used as error text, clears AA on the panel but not AAA on its tint.
    const tokens = { ...themeTokens(css, ":root.aurora-mode"), "--text-muted": "#9a9dc4" };
    expect(failures(tokens, "AA").some((f) => f.what.startsWith("muted text"))).toBe(false);
    expect(failures(tokens, "AAA").some((f) => f.what.startsWith("muted text"))).toBe(true);
  });
});

describe("the Nightshade theme", () => {
  const own = extractTokens(css, ":root.nightshade-mode");

  it("declares every colour token itself, the syntax colours included, so nothing is inherited", () => {
    const dark = extractTokens(css, ":root");
    const hc = extractTokens(css, ":root.high-contrast-mode");
    const missing = [...Object.keys(dark), ...Object.keys(hc)].filter(
      (k) => !k.startsWith("--font-") && k !== "--base-font-size" && !(k in own),
    );
    expect(missing).toEqual([]);
  });

  it("uses the polar night-plum grounds and boreal ribbon colours", () => {
    expect([
      own["--bg-main"],
      own["--bg-panel"],
      own["--bg-editor"],
      own["--bg-terminal"],
      own["--bg-hover"],
      own["--bg-active"],
    ]).toEqual(["#160c22", "#0f0718", "#0f0718", "#0f0718", "#1f1130", "#27163b"]);
    expect([own["--text-primary"], own["--text-secondary"], own["--text-muted"]]).toEqual([
      "#faf5ff",
      "#f2e8fd",
      "#decff4",
    ]);
    expect([own["--accent-color"], own["--success-color"], own["--error-color"], own["--warning-color"]]).toEqual([
      "#5ef4ff",
      "#52f5a8",
      "#ffc4d0",
      "#ffd654",
    ]);
    expect([
      own["--tag-color"],
      own["--tier-event"],
      own["--tier-semantic"],
      own["--term-name"],
      own["--border-color"],
    ]).toEqual(["#f4c6ff", "#f4c6ff", "#9cc8ff", "#5ef4ff", "#c5b2e3"]);
    expect([own["--button-fill"], own["--on-button"]]).toEqual(["#ffd654", "#0f0718"]);
    // The solar-gold button with its night-plum label clears both 14:1 (WCAG 2.2) and Lc +83 (APCA 0.0.98G).
    expect(tokenContrast(own["--on-button"], own["--button-fill"])!).toBeGreaterThan(14);
    expect(tokenApca(own["--on-button"], own["--button-fill"])!).toBeGreaterThan(80);
  });

  it("leaves the High Contrast and Basalt themes' own colours as they were", () => {
    const hc = extractTokens(css, ":root.high-contrast-mode");
    const basalt = extractTokens(css, ":root.basalt-mode");
    expect([hc["--bg-main"], hc["--text-primary"], hc["--accent-color"], hc["--button-fill"]]).toEqual([
      "#0a0a0a",
      "#ffffff",
      "#ffff00",
      "#000000",
    ]);
    expect([basalt["--bg-main"], basalt["--text-primary"], basalt["--accent-color"], basalt["--button-fill"]]).toEqual([
      "#131210",
      "#efeadf",
      "#ffe45c",
      "#3ddc84",
    ]);
  });

  it("grades its control and panel edges, its syntax colours and its tags, at AAA", () => {
    const graded = pairings(themeTokens(css, ":root.nightshade-mode"), "AAA");
    expect(graded.filter((p) => p.what.startsWith("graphic: control and panel edge")).length).toBe(5);
    expect(graded.filter((p) => p.what.startsWith("syntax ")).length).toBe(12);
    expect(graded.find((p) => p.what === "tag text on its tint over the main background")?.min).toBe(AAA_NORMAL_TEXT);
  });

  it("clears the APCA-W3 0.0.98G Gold readability levels across every pairing (Lc 90 / 75 / 60)", () => {
    // Reference polarity check on pure black and pure white first.
    const black = parseColor("#000000")!.rgb;
    const white = parseColor("#ffffff")!.rgb;
    expect(apcaContrast(black, white)).toBeCloseTo(106.04, 1);
    expect(apcaContrast(white, black)).toBeCloseTo(-107.88, 1);

    const tokens = themeTokens(css, ":root.nightshade-mode");
    const set = pairings(tokens, "AAA");
    expect(set.filter((p) => apcaTarget(p) === APCA_GOLD_BODY_TEXT).length).toBeGreaterThanOrEqual(20);
    expect(set.filter((p) => apcaTarget(p) === APCA_GOLD_OTHER_TEXT).length).toBeGreaterThanOrEqual(50);
    expect(set.filter((p) => apcaTarget(p) === APCA_GOLD_UI_OR_LARGE).length).toBeGreaterThanOrEqual(20);

    const bad = apcaFailures(tokens, "AAA");
    expect(bad.map((f) => `${f.what}: Lc ${f.lc.toFixed(1)} (needs |Lc| >= ${f.minLc}) — ${f.fg} on ${f.bg}`)).toEqual(
      [],
    );
  });

  it("the gate fails an Nightshade palette that clears AA but not AAA, or misses APCA Gold", () => {
    const tokens = { ...themeTokens(css, ":root.nightshade-mode"), "--code-name": "#7a9fe0" };
    expect(failures(tokens, "AA").some((f) => f.what.startsWith("code name"))).toBe(false);
    expect(failures(tokens, "AAA").some((f) => f.what.startsWith("code name"))).toBe(true);
    expect(apcaFailures(tokens, "AAA").some((f) => f.what.startsWith("code name"))).toBe(true);
  });
});

describe("the Pastel Prism theme", () => {
  const own = extractTokens(css, ":root.pastel-prism-mode");

  it("declares every colour token itself, the syntax colours included, so nothing is inherited", () => {
    const dark = extractTokens(css, ":root");
    const hc = extractTokens(css, ":root.high-contrast-mode");
    const missing = [...Object.keys(dark), ...Object.keys(hc)].filter(
      (k) => !k.startsWith("--font-") && k !== "--base-font-size" && !(k in own),
    );
    expect(missing).toEqual([]);
  });

  it("uses the lime, pink, ink, blue and violet (2026-10-30)", () => {
    // The pink #F3C6F2 is lightened a step, so body text on it reaches APCA Lc 90.
    expect([own["--bg-panel"], own["--bg-editor"], own["--bg-terminal"], own["--bg-main"], own["--bg-active"]]).toEqual(
      ["#f3fec0", "#f3fec0", "#f3fec0", "#f8ddf7", "#f8ddf7"],
    );
    expect(own["--text-primary"]).toBe("#021117");
    expect([own["--border-color"], own["--tier-semantic"], own["--tier-event"]]).toEqual([
      "#1d4ed8",
      "#1d4ed8",
      "#7c3aed",
    ]);
    // The measured contrasts: text on the lime 18.03:1.
    expect(tokenContrast(own["--text-primary"], own["--bg-panel"])!).toBeCloseTo(18.03, 1);
  });

  it("clears the APCA-W3 0.0.98G Gold levels across every pairing (Lc 90 / 75 / 60) as well as AAA", () => {
    const tokens = themeTokens(css, ":root.pastel-prism-mode");
    expect(failures(tokens, "AAA")).toEqual([]);
    const bad = apcaFailures(tokens, "AAA");
    expect(bad.map((f) => `${f.what}: Lc ${f.lc.toFixed(1)} (needs |Lc| >= ${f.minLc}) - ${f.fg} on ${f.bg}`)).toEqual(
      [],
    );
  });

  it("the gate fails it with the original pink, which keeps body text at Lc 80", () => {
    const tokens = { ...themeTokens(css, ":root.pastel-prism-mode"), "--bg-main": "#f3c6f2", "--bg-active": "#f3c6f2" };
    expect(failures(tokens, "AAA").some((f) => f.what === "primary text on main background")).toBe(false);
    expect(apcaFailures(tokens, "AAA").some((f) => f.what === "primary text on main background")).toBe(true);
  });
});
describe("the Tessera theme", () => {
  const own = extractTokens(css, ":root.tessera-mode");

  it("declares every colour token itself, the syntax colours included, so nothing is inherited", () => {
    const dark = extractTokens(css, ":root");
    const hc = extractTokens(css, ":root.high-contrast-mode");
    const missing = [...Object.keys(dark), ...Object.keys(hc)].filter(
      (k) => !k.startsWith("--font-") && k !== "--base-font-size" && !(k in own),
    );
    expect(missing).toEqual([]);
  });

  it("uses the iron-lead cames, parchment-vellum text, gold-leaf tesserae and stained-glass jewel colours", () => {
    expect([
      own["--bg-main"],
      own["--bg-panel"],
      own["--bg-editor"],
      own["--bg-terminal"],
      own["--bg-hover"],
      own["--bg-active"],
    ]).toEqual(["#14110e", "#0c0a08", "#0c0a08", "#0c0a08", "#1d1814", "#10203a"]);
    expect([own["--text-primary"], own["--text-secondary"], own["--text-muted"]]).toEqual([
      "#fcf7ed",
      "#f3eadb",
      "#dfd5c3",
    ]);
    expect([own["--accent-color"], own["--success-color"], own["--error-color"], own["--warning-color"]]).toEqual([
      "#ffd242",
      "#42f09c",
      "#ffc4d0",
      "#ffcf52",
    ]);
    expect([
      own["--tag-color"],
      own["--tier-event"],
      own["--tier-semantic"],
      own["--term-name"],
      own["--border-color"],
    ]).toEqual(["#f5beff", "#eaadff", "#87bcff", "#b8d6ff", "#c8beae"]);
    expect([own["--button-fill"], own["--on-button"], own["--button-border"]]).toEqual([
      "#12357a",
      "#fcf7ed",
      "#ffd242",
    ]);
    // The deep lapis stained-glass button with its parchment-vellum label clears 10:1 (WCAG 2.2) and |Lc| 94 (APCA 0.0.98G).
    expect(tokenContrast(own["--on-button"], own["--button-fill"])!).toBeGreaterThan(10);
    expect(Math.abs(tokenApca(own["--on-button"], own["--button-fill"])!)).toBeGreaterThan(90);
  });

  it("leaves the High Contrast, Basalt, Aurora and Nightshade themes' own colours as they were", () => {
    const hc = extractTokens(css, ":root.high-contrast-mode");
    const basalt = extractTokens(css, ":root.basalt-mode");
    const aurora = extractTokens(css, ":root.aurora-mode");
    const nightshade = extractTokens(css, ":root.nightshade-mode");
    expect([hc["--bg-main"], hc["--text-primary"], hc["--accent-color"], hc["--button-fill"]]).toEqual([
      "#0a0a0a",
      "#ffffff",
      "#ffff00",
      "#000000",
    ]);
    expect([basalt["--bg-main"], basalt["--text-primary"], basalt["--accent-color"], basalt["--button-fill"]]).toEqual([
      "#131210",
      "#efeadf",
      "#ffe45c",
      "#3ddc84",
    ]);
    expect([aurora["--bg-main"], aurora["--text-primary"], aurora["--accent-color"], aurora["--button-fill"]]).toEqual([
      "#141130",
      "#f2f3ff",
      "#5ee6ff",
      "#5ee6ff",
    ]);
    expect([
      nightshade["--bg-main"],
      nightshade["--text-primary"],
      nightshade["--accent-color"],
      nightshade["--button-fill"],
    ]).toEqual(["#160c22", "#faf5ff", "#5ef4ff", "#ffd654"]);
  });

  it("grades its control and panel edges, its syntax colours and its tags, at AAA", () => {
    const graded = pairings(themeTokens(css, ":root.tessera-mode"), "AAA");
    expect(graded.filter((p) => p.what.startsWith("graphic: control and panel edge")).length).toBe(5);
    expect(graded.filter((p) => p.what.startsWith("syntax ")).length).toBe(12);
    expect(graded.find((p) => p.what === "tag text on its tint over the main background")?.min).toBe(AAA_NORMAL_TEXT);
  });

  it("clears the APCA-W3 0.0.98G Gold readability levels across every pairing (Lc 90 / 75 / 60)", () => {
    const tokens = themeTokens(css, ":root.tessera-mode");
    const set = pairings(tokens, "AAA");
    expect(set.filter((p) => apcaTarget(p) === APCA_GOLD_BODY_TEXT).length).toBeGreaterThanOrEqual(20);
    expect(set.filter((p) => apcaTarget(p) === APCA_GOLD_OTHER_TEXT).length).toBeGreaterThanOrEqual(50);
    expect(set.filter((p) => apcaTarget(p) === APCA_GOLD_UI_OR_LARGE).length).toBeGreaterThanOrEqual(20);

    const bad = apcaFailures(tokens, "AAA");
    expect(bad.map((f) => `${f.what}: Lc ${f.lc.toFixed(1)} (needs |Lc| >= ${f.minLc}) — ${f.fg} on ${f.bg}`)).toEqual(
      [],
    );
  });

  it("the gate fails a Tessera palette that clears AA but not AAA, or misses APCA Gold", () => {
    const tokens = { ...themeTokens(css, ":root.tessera-mode"), "--code-name": "#6f9ce0" };
    expect(failures(tokens, "AA").some((f) => f.what.startsWith("code name"))).toBe(false);
    expect(failures(tokens, "AAA").some((f) => f.what.startsWith("code name"))).toBe(true);
    expect(apcaFailures(tokens, "AAA").some((f) => f.what.startsWith("code name"))).toBe(true);
  });
});
describe("the Nishiki theme", () => {
  const own = extractTokens(css, ":root.nishiki-mode");

  it("declares every colour token itself, the syntax colours included, so nothing is inherited", () => {
    const dark = extractTokens(css, ":root");
    const hc = extractTokens(css, ":root.high-contrast-mode");
    const missing = [...Object.keys(dark), ...Object.keys(hc)].filter(
      (k) => !k.startsWith("--font-") && k !== "--base-font-size" && !(k in own),
    );
    expect(missing).toEqual([]);
  });

  it("is a light theme: sumi ink on washi, with every ground lighter than its text", () => {
    for (const ground of [
      "--bg-main",
      "--bg-panel",
      "--bg-editor",
      "--bg-terminal",
      "--bg-active",
      "--bg-hover",
      "--output-bg",
      "--addon-bg",
    ]) {
      expect(luminance(parseColor(own[ground])!.rgb), ground).toBeGreaterThan(0.75);
    }
    expect(luminance(parseColor(own["--text-primary"])!.rgb)).toBeLessThan(0.01);
    // APCA is polarity-aware: dark text on a light ground scores positive, and that is the polarity graded here.
    expect(tokenApca(own["--text-primary"], own["--bg-main"])!).toBeGreaterThan(90);
    expect(tokenApca(own["--term-text"], own["--bg-terminal"])!).toBeGreaterThan(90);
  });

  it("uses the woodblock print's inks: Prussian blue, beni red, pine green, burnt ochre, kakishibu and murasaki", () => {
    expect([
      own["--bg-main"],
      own["--bg-panel"],
      own["--bg-editor"],
      own["--bg-terminal"],
      own["--bg-hover"],
      own["--bg-active"],
    ]).toEqual(["#f3ead8", "#faf4e6", "#fdf9ef", "#f7f0e1", "#f0e6d1", "#e2e9f2"]);
    expect([own["--text-primary"], own["--text-secondary"], own["--text-muted"]]).toEqual([
      "#0b0907",
      "#171310",
      "#3b342c",
    ]);
    expect([own["--accent-color"], own["--success-color"], own["--error-color"], own["--warning-color"]]).toEqual([
      "#143a70",
      "#16512a",
      "#801010",
      "#553800",
    ]);
    expect([
      own["--tag-color"],
      own["--tier-event"],
      own["--tier-semantic"],
      own["--code-value"],
      own["--border-color"],
    ]).toEqual(["#512478", "#512478", "#143a70", "#7a3300", "#5a524a"]);
    expect([own["--button-fill"], own["--on-button"]]).toEqual(["#143a70", "#fbf6ea"]);
    // The Prussian-blue button with its washi label clears 10:1 (WCAG 2.2) and |Lc| 93 (APCA 0.0.98G, light on dark here).
    expect(tokenContrast(own["--on-button"], own["--button-fill"])!).toBeGreaterThan(10);
    expect(tokenApca(own["--on-button"], own["--button-fill"])!).toBeLessThan(-90);
  });

  it("leaves the High Contrast and Basalt themes' own colours as they were", () => {
    const hc = extractTokens(css, ":root.high-contrast-mode");
    const basalt = extractTokens(css, ":root.basalt-mode");
    expect([hc["--bg-main"], hc["--text-primary"], hc["--accent-color"], hc["--button-fill"]]).toEqual([
      "#0a0a0a",
      "#ffffff",
      "#ffff00",
      "#000000",
    ]);
    expect([basalt["--bg-main"], basalt["--text-primary"], basalt["--accent-color"], basalt["--button-fill"]]).toEqual([
      "#131210",
      "#efeadf",
      "#ffe45c",
      "#3ddc84",
    ]);
  });

  it("grades its control and panel edges, its syntax colours and its tags, at AAA", () => {
    const graded = pairings(themeTokens(css, ":root.nishiki-mode"), "AAA");
    expect(graded.filter((p) => p.what.startsWith("graphic: control and panel edge")).length).toBe(5);
    expect(graded.filter((p) => p.what.startsWith("syntax ")).length).toBe(12);
    expect(graded.find((p) => p.what === "tag text on its tint over the main background")?.min).toBe(AAA_NORMAL_TEXT);
  });

  it("clears the APCA-W3 0.0.98G Gold readability levels across every pairing (Lc 90 / 75 / 60), in its own polarity", () => {
    const tokens = themeTokens(css, ":root.nishiki-mode");
    const set = pairings(tokens, "AAA");
    expect(set.filter((p) => apcaTarget(p) === APCA_GOLD_BODY_TEXT).length).toBeGreaterThanOrEqual(20);
    expect(set.filter((p) => apcaTarget(p) === APCA_GOLD_OTHER_TEXT).length).toBeGreaterThanOrEqual(50);
    expect(set.filter((p) => apcaTarget(p) === APCA_GOLD_UI_OR_LARGE).length).toBeGreaterThanOrEqual(20);
    // Most pairings are dark on light and score positive; the filled buttons, the tooltip and the held divider's grip
    // are light on dark and score negative. Both polarities are present and both are graded by magnitude.
    const signs = set.map((p) => Math.sign(tokenApca(p.fg, p.bg)!));
    expect(signs.filter((s) => s > 0).length).toBeGreaterThan(80);
    expect(signs.filter((s) => s < 0).length).toBeGreaterThanOrEqual(7);

    const bad = apcaFailures(tokens, "AAA");
    expect(bad.map((f) => `${f.what}: Lc ${f.lc.toFixed(1)} (needs |Lc| >= ${f.minLc}) — ${f.fg} on ${f.bg}`)).toEqual(
      [],
    );
  });

  it("the gate fails a Nishiki palette that clears AA but not AAA, or misses APCA Gold", () => {
    const tokens = { ...themeTokens(css, ":root.nishiki-mode"), "--code-name": "#245a93" };
    expect(failures(tokens, "AA").some((f) => f.what.startsWith("code name"))).toBe(false);
    expect(failures(tokens, "AAA").some((f) => f.what.startsWith("code name"))).toBe(true);
    expect(apcaFailures(tokens, "AAA").some((f) => f.what.startsWith("code name"))).toBe(true);
  });
});

describe("the gate can fail", () => {
  it("rejects a palette that breaches AA", () => {
    // Proven fallible rather than assumed so: a deliberately terrible palette must be caught. A
    // green gate is only evidence if a red one is reachable.
    const broken = {
      ...themeTokens(css, ":root"),
      "--text-primary": "#101010",
      "--text-secondary": "#111111",
    };
    const bad = failures(broken);
    expect(bad.length).toBeGreaterThan(0);
    expect(bad.some((f) => f.what.includes("primary text"))).toBe(true);
  });
});

describe("the stylesheet sets colours only through its tokens", () => {
  // The palette gate grades tokens, so a colour written into a rule is a colour nobody grades (the terminal's emerald,
  // the model download card's slate palette and white on the dark theme's accent all were, until 2026-10-29). Outside
  // the token blocks (`:root`, `:root.light-mode`, `:root.high-contrast-mode`, `:root.basalt-mode`, `:root.aurora-mode`, `:root.nightshade-mode`, `:root.pastel-prism-mode`, `:root.nishiki-mode`), a rule may name a
  // colour only as `var(--token)`, with an optional fallback. A `color-mix()` is a colour nobody grades too, so none is allowed: each
  // one became a token (2026-10-29). System colours in highContrast.css are not literals and are not scanned.
  const literal = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(|:\s*(?:white|black)\b/;

  /** The stylesheet with its token blocks blanked out, line numbers kept. */
  function rulesOnly(text: string): string[] {
    const lines = text.split("\n");
    let inTokens = false;
    return lines.map((line) => {
      if (
        /^:root(\.light-mode|\.high-contrast-mode|\.basalt-mode|\.aurora-mode|\.nightshade-mode|\.pastel-prism-mode|\.tessera-mode|\.nishiki-mode)?\s*\{/.test(
          line,
        )
      )
        inTokens = true;
      const out = inTokens ? "" : line;
      if (inTokens && /^\}/.test(line)) inTokens = false;
      return out;
    });
  }

  it("finds the token blocks and the rules (not vacuous)", () => {
    const rules = rulesOnly(css);
    expect(rules.filter((l) => l === "").length).toBeGreaterThan(100);
    expect(rules.some((l) => l.includes(".terminal-container"))).toBe(true);
  });

  it("no rule in index.css writes a colour literal", () => {
    const found: string[] = [];
    rulesOnly(css).forEach((line, i) => {
      const bare = line.replace(/\/\*.*?\*\//g, "").replace(/var\(--[\w-]+,\s*[^)]*\)/g, "");
      if (literal.test(bare)) found.push(`index.css:${i + 1}: ${line.trim()}`);
    });
    expect(found, found.join("\n")).toEqual([]);
  });

  it("no rule in either stylesheet mixes a colour with color-mix(), which the gate cannot grade", () => {
    const found: string[] = [];
    for (const [file, text] of [
      ["index.css", css],
      ["highContrast.css", hcRaw],
    ] as [string, string][]) {
      text.split("\n").forEach((line, i) => {
        if (/color-mix\(/.test(line.replace(/\/\*.*?\*\//g, "")) && !/^\s*(\/?\*)/.test(line))
          found.push(`${file}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(found, found.join("\n")).toEqual([]);
  });

  it("each token that replaced a color-mix() is graded in every theme, or named as decoration", () => {
    const replaced = [
      "--warning-border",
      "--error-border",
      "--error-border-soft",
      "--success-tint",
      "--error-tint-faint",
      "--error-tint",
      "--error-tint-strong",
      "--viz-owner-bar",
      "--viz-shared-bar",
      "--viz-mut-bar",
      "--errxlate-bg",
      "--flow-node-terminal-fill",
    ];
    for (const [name, selector, level] of THEMES) {
      const tokens = themeTokens(css, selector);
      for (const token of replaced) {
        expect(tokens[token], `${name} defines ${token}`).toBeTruthy();
        if (token in DECORATIVE_TOKENS) continue;
        // Graded means a bad value fails the gate: the token set to the text drawn on it (or, for a bar, to the panel
        // it is drawn on) makes a 1:1 pairing that must be caught.
        const bad = token.endsWith("-bar") ? tokens["--bg-panel"] : tokens["--text-primary"];
        expect(failures({ ...tokens, [token]: bad }, level).length, `${name} grades ${token}`).toBeGreaterThan(
          failures(tokens, level).length,
        );
      }
    }
    // The graded pairings themselves, by name.
    const names = pairings(themeTokens(css, ":root")).map((p) => p.what);
    for (const what of [
      "text on a completed step card",
      "code on an error-marked timeline line",
      "text on a timeline error cell or note",
      "text on the error translation box",
      "error code chip on the error translation box",
      "flow graph end node label",
      "graphic: owner bar on panel",
      "graphic: shared borrow bar on panel",
      "graphic: mutable borrow bar on panel",
    ]) {
      expect(names).toContain(what);
    }
  });

  it("every token a rule or component names is defined, so no fallback is the colour in use", () => {
    const sources = import.meta.glob(["../**/*.tsx", "../**/*.ts", "!../**/*.test.*"], {
      query: "?raw",
      import: "default",
      eager: true,
    }) as Record<string, string>;
    const defined = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
    const missing = new Set<string>();
    for (const text of [css, ...Object.values(sources)]) {
      for (const m of text.matchAll(/var\((--[\w-]+)/g)) if (!defined.has(m[1])) missing.add(m[1]);
    }
    // Set inline by the component that uses it, or a font fallback; neither is a colour.
    for (const set of ["--viz-cols", "--font-ui", "--bg-primary"]) missing.delete(set);
    expect([...missing]).toEqual([]);
  });
});

describe("the newer surfaces are graded, in every theme", () => {
  for (const [name, selector, level] of THEMES) {
    it(`${name}: the code, terminal-chrome and button pairings are present`, () => {
      const graded = pairings(themeTokens(css, selector), level).map((p) => p.what);
      for (const what of [
        "code name text on panel",
        "code value text on active row",
        "checkpoint title on checkpoint panel",
        "banner text on banner ground",
        "Stop label on red",
        "Continue label on amber",
        "add-on text on add-on ground",
        "add-on label and symbol on add-on ground",
        "example output on output ground",
        "Output label on output ground",
      ]) {
        expect(graded, `${name} grades "${what}"`).toContain(what);
      }
    });
  }
});

describe("the reading's add-ons have their own tokens", () => {
  for (const [name, selector] of THEMES) {
    it(`${name}: declares the add-on and output tokens`, () => {
      // The theme's own block: the light theme must not inherit the dark tint.
      const own = extractTokens(css, selector);
      for (const token of ["--addon-bg", "--addon-border", "--addon-mark", "--output-bg"])
        expect(own[token], `${name} ${token}`).toBeTruthy();
    });
  }

  it("uses the Pastel Prism colours", () => {
    const dark = themeTokens(css, ":root");
    const light = themeTokens(css, ":root.light-mode");
    expect([dark["--addon-bg"], dark["--addon-border"], dark["--addon-mark"]]).toEqual([
      "#173d2c",
      "#3db87a",
      "#3db87a",
    ]);
    expect([light["--addon-bg"], light["--addon-border"]]).toEqual(["#f0ece4", "#e4dfd6"]);
    // The tint behind the text measures 9 to 12:1 in the dark theme.
    const ratio = tokenContrast(dark["--text-primary"], dark["--addon-bg"])!;
    expect(ratio).toBeGreaterThan(9);
    expect(ratio).toBeLessThan(12);
  });
});

describe("components take their colours from the theme", () => {
  // The palette gate above cannot see a colour written into a component, so none may be: a hex value or rgb()/rgba()
  // in a .tsx file is a colour the light theme never adjusts. A `var(--token, #fallback)` fallback is allowed.
  const sources = import.meta.glob(["../**/*.tsx", "../**/*.ts"], {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>;
  const colour = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b|\brgba?\(/g;

  it("finds the component sources (not vacuous)", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(50);
  });

  it("no component hard-codes a colour", () => {
    const found: string[] = [];
    for (const [file, text] of Object.entries(sources)) {
      if (file.includes(".test.") || file.endsWith("/contrast.ts")) continue;
      text.split("\n").forEach((line, i) => {
        const bare = line.replace(/var\(--[\w-]+,\s*[^)]*\)/g, "");
        if (colour.test(bare)) found.push(`${file}:${i + 1}: ${line.trim().slice(0, 100)}`);
        colour.lastIndex = 0;
      });
    }
    expect(found, found.join("\n")).toEqual([]);
  });
});
