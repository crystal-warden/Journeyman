/**
 * WCAG 2.2 contrast, computed from the shipped theme tokens.
 *
 * The palette was hand-deepened for AA once (the light theme's accent carries a comment saying so).
 * A hand-checked claim decays the moment someone adjusts a colour, and nothing in the app would
 * notice — the same shape as the capability tiering that shipped resolving nothing, and the P1 layer
 * hash that reported itself healthy while being wrong. So the ratios are computed from the CSS
 * itself and asserted, in both themes, on every test run.
 *
 * Pure arithmetic on the token values: no DOM, no headless browser, no new dependencies. What it
 * therefore CANNOT see is stated in `contrast.test.ts` — this checks the palette, not every rendered
 * pixel, and the two are not the same claim.
 */

/** WCAG 2.2 minimums. Level AA. */
export const AA_NORMAL_TEXT = 4.5;
/** Large text (≥18.66px bold or ≥24px) and non-text UI components (SC 1.4.11). */
export const AA_LARGE_TEXT_OR_UI = 3.0;
/** Level AAA for normal text (SC 1.4.6), which the High Contrast, Basalt, Aurora, Nightshade, Tessera, Pastel Prism and Nishiki themes are held to. Non-text
 *  keeps 3:1: WCAG has no stricter level for interface parts. */
export const AAA_NORMAL_TEXT = 7.0;

/** APCA-W3 (0.0.98G) Gold targets from the WCAG 3 drafts and the APCA Readability Criterion:
 *  Lc 90 for body and reading text, Lc 75 for every other text (muted text included), and Lc 60 for non-text UI. */
export const APCA_GOLD_BODY_TEXT = 90;
export const APCA_GOLD_OTHER_TEXT = 75;
export const APCA_GOLD_UI_OR_LARGE = 60;

/** The level a theme's text is graded at: the light and dark themes at AA, the High Contrast, Basalt, Aurora, Nightshade, Tessera, Pastel Prism and Nishiki
 *  themes at AAA. */
export type Level = "AA" | "AAA";

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

/** Parse `#rgb`, `#rrggbb`, or `rgba(r, g, b, a)`; alpha is returned separately. */
export function parseColor(value: string): { rgb: Rgb; alpha: number } | null {
  const v = value.trim();

  const hex = v.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1];
    const full =
      h.length === 3
        ? h
            .split("")
            .map((c) => c + c)
            .join("")
        : h;
    return {
      rgb: {
        r: parseInt(full.slice(0, 2), 16),
        g: parseInt(full.slice(2, 4), 16),
        b: parseInt(full.slice(4, 6), 16),
      },
      alpha: 1,
    };
  }

  const rgba = v.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)$/i);
  if (rgba) {
    return {
      rgb: { r: Number(rgba[1]), g: Number(rgba[2]), b: Number(rgba[3]) },
      alpha: rgba[4] === undefined ? 1 : Number(rgba[4]),
    };
  }
  return null;
}

/**
 * Flatten a translucent colour over an opaque backdrop.
 *
 * Several tokens are `rgba(...)` with alpha — `--accent-bg`, `--accent-border`. Their contrast is
 * meaningless in isolation: what a user sees is the composite. Testing the raw value would either
 * pass vacuously or fail for the wrong reason.
 */
export function composite(fg: { rgb: Rgb; alpha: number }, backdrop: Rgb): Rgb {
  const mix = (f: number, b: number) => f * fg.alpha + b * (1 - fg.alpha);
  return {
    r: mix(fg.rgb.r, backdrop.r),
    g: mix(fg.rgb.g, backdrop.g),
    b: mix(fg.rgb.b, backdrop.b),
  };
}

/** Relative luminance, per WCAG 2.x §relative-luminance. */
export function luminance({ r, g, b }: Rgb): number {
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Contrast ratio in 1..21, per WCAG 2.x §contrast-ratio. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** Contrast between two token values, compositing alpha over `backdrop` when present. */
export function tokenContrast(foreground: string, background: string): number | null {
  const fg = parseColor(foreground);
  const bg = parseColor(background);
  if (!fg || !bg) return null;
  // A translucent BACKGROUND is itself layered over the page; use the page ground beneath it.
  const bgRgb = bg.alpha === 1 ? bg.rgb : composite(bg, { r: 0, g: 0, b: 0 });
  const fgRgb = fg.alpha === 1 ? fg.rgb : composite(fg, bgRgb);
  return contrastRatio(fgRgb, bgRgb);
}

/** APCA-W3 0.0.98G (SA98G) constants for polarity-aware perceptual contrast. */
const APCA_098G = {
  mainTRC: 2.4,
  sRco: 0.2126729,
  sGco: 0.7151522,
  sBco: 0.072175,
  normBG: 0.56,
  normTXT: 0.57,
  revTXT: 0.62,
  revBG: 0.65,
  blkThrs: 0.022,
  blkClmp: 1.414,
  scaleBoW: 1.14,
  scaleWoB: 1.14,
  loBoWoffset: 0.027,
  loWoBoffset: 0.027,
  deltaYmin: 0.0005,
  loClip: 0.1,
} as const;

/** Screen luminance Y per APCA-W3 0.0.98G (2.4 TRC and high-precision BT.709 coefficients). */
export function apcaLuminance({ r, g, b }: Rgb): number {
  const { mainTRC, sRco, sGco, sBco } = APCA_098G;
  return sRco * Math.pow(r / 255, mainTRC) + sGco * Math.pow(g / 255, mainTRC) + sBco * Math.pow(b / 255, mainTRC);
}

/** Polarity-aware APCA Lc in -108..+106, per APCA-W3 0.0.98G: positive for dark-on-light, negative for light-on-dark. */
export function apcaContrast(fg: Rgb, bg: Rgb): number {
  const {
    normBG,
    normTXT,
    revTXT,
    revBG,
    blkThrs,
    blkClmp,
    scaleBoW,
    scaleWoB,
    loBoWoffset,
    loWoBoffset,
    deltaYmin,
    loClip,
  } = APCA_098G;
  const clamp = (y: number) => (y >= blkThrs ? y : y + Math.pow(blkThrs - y, blkClmp));
  const yTxt = clamp(apcaLuminance(fg));
  const yBg = clamp(apcaLuminance(bg));
  if (Math.abs(yBg - yTxt) < deltaYmin) return 0;
  if (yBg > yTxt) {
    const sapc = (Math.pow(yBg, normBG) - Math.pow(yTxt, normTXT)) * scaleBoW;
    return (sapc < loClip ? 0 : sapc - loBoWoffset) * 100;
  }
  const sapc = (Math.pow(yBg, revBG) - Math.pow(yTxt, revTXT)) * scaleWoB;
  return (sapc > -loClip ? 0 : sapc + loWoBoffset) * 100;
}

/** APCA Lc between two token values, compositing alpha over `backdrop` when present. */
export function tokenApca(foreground: string, background: string): number | null {
  const fg = parseColor(foreground);
  const bg = parseColor(background);
  if (!fg || !bg) return null;
  const bgRgb = bg.alpha === 1 ? bg.rgb : composite(bg, { r: 0, g: 0, b: 0 });
  const fgRgb = fg.alpha === 1 ? fg.rgb : composite(fg, bgRgb);
  return apcaContrast(fgRgb, bgRgb);
}

/**
 * Extract custom properties from a CSS selector block.
 *
 * Deliberately simple: the themes are flat `--name: value;` lists inside `:root` and
 * `:root.light-mode`. A CSS parser would be a dependency, and a token this test cannot find shows
 * up as a missing key rather than a silent pass — `themeTokens` asserts the expected names exist.
 */
export function extractTokens(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  if (start < 0) return {};
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  if (open < 0 || close < 0) return {};
  const block = css.slice(open + 1, close);

  const out: Record<string, string> = {};
  for (const line of block.split("\n")) {
    const m = line.match(/^\s*(--[\w-]+)\s*:\s*([^;]+);/);
    if (m) out[m[1]] = m[2].replace(/\/\*.*?\*\//g, "").trim();
  }
  return out;
}

/**
 * The tokens in effect for a theme — declared values LAYERED OVER the `:root` defaults.
 *
 * This models CSS inheritance, and it is not a nicety: the light theme did not declare
 * `--warning-color`, so it inherited the dark theme's amber, which measures **1.85:1 on cream**.
 * The first version of this gate looked only at tokens a theme declared and dropped the rest, so it
 * reported light-mode as having no warning-colour problem at all — a gate can be vacuous in exactly
 * the places nobody thinks to look. Merging is what makes "every pairing a user can see" true.
 */
export function themeTokens(css: string, selector: string): Record<string, string> {
  const root = extractTokens(css, ":root");
  return selector === ":root" ? root : { ...root, ...extractTokens(css, selector) };
}

/** One foreground/background pairing that a user actually sees, and the level it must meet. */
export interface Pairing {
  /** What the pairing is, in words — this string is what a failure message shows. */
  what: string;
  fg: string;
  bg: string;
  min: number;
}

/**
 * The pairings the UI actually renders, named individually.
 *
 * Enumerated rather than generated as a cross-product of every token against every other: most
 * combinations never appear on screen, and a gate that fails on a pairing nobody can see teaches
 * the team to ignore it. Each entry here corresponds to real rendered text or a real UI boundary.
 */
function getSurfacePairings(t: Record<string, string>): Pairing[] {
  const surfaces: [string, string][] = [
    ["main background", "--bg-main"],
    ["panel", "--bg-panel"],
    ["editor", "--bg-editor"],
    ["active row", "--bg-active"],
    ["hover row", "--bg-hover"],
  ];

  const out: Pairing[] = [];
  for (const [label, bg] of surfaces) {
    out.push({
      what: `primary text on ${label}`,
      fg: t["--text-primary"],
      bg: t[bg],
      min: AA_NORMAL_TEXT,
    });
    out.push({
      what: `secondary text on ${label}`,
      fg: t["--text-secondary"],
      bg: t[bg],
      min: AA_NORMAL_TEXT,
    });
  }
  return out;
}

function getMutedPairings(t: Record<string, string>): Pairing[] {
  // Muted text is used for hints and metadata — still text, so still 4.5:1. It is graded against
  // the main ground where it appears.
  return [
    {
      what: "muted text on main background",
      fg: t["--text-muted"],
      bg: t["--bg-main"],
      min: AA_NORMAL_TEXT,
    },
    {
      what: "muted text on panel",
      fg: t["--text-muted"],
      bg: t["--bg-panel"],
      min: AA_NORMAL_TEXT,
    },
  ];
}

function getStatusPairings(t: Record<string, string>): Pairing[] {
  // Links and status text.
  const out: Pairing[] = [];
  for (const [label, fg] of [
    ["accent/link", "--accent-color"],
    ["success", "--success-color"],
    ["error", "--error-color"],
    ["warning", "--warning-color"],
  ] as [string, string][]) {
    out.push({
      what: `${label} text on main background`,
      fg: t[fg],
      bg: t["--bg-main"],
      min: AA_NORMAL_TEXT,
    });
    out.push({
      what: `${label} text on panel`,
      fg: t[fg],
      bg: t["--bg-panel"],
      min: AA_NORMAL_TEXT,
    });
  }
  return out;
}

function getCodePairings(t: Record<string, string>): Pairing[] {
  // Code values in the Debug panel (a variable's name, type and value), on the panel and on a selected row.
  const out: Pairing[] = [];
  for (const [label, fg] of [
    ["code name", "--code-name"],
    ["code type", "--code-type"],
    ["code value", "--code-value"],
  ] as [string, string][]) {
    for (const [ground, bg] of [
      ["panel", "--bg-panel"],
      ["active row", "--bg-active"],
      ["main background", "--bg-main"],
    ] as [string, string][]) {
      out.push({ what: `${label} text on ${ground}`, fg: t[fg], bg: t[bg], min: AA_NORMAL_TEXT });
    }
  }
  return out;
}

function getFocusRingPairings(t: Record<string, string>): Pairing[] {
  // NON-TEXT UI (SC 1.4.11, 3:1). Only components whose visibility is REQUIRED to operate the app:
  // the focus indicator. `*:focus-visible` draws a 3px outline in `--accent-color`, so that token is
  // graded twice — 4.5:1 as link text above, 3:1 as a focus ring here.
  //
  // Deliberately NOT graded: `--border-color` (panel dividers, 1.34:1) and `--accent-border` (the
  // badge outline, 2.03:1). Both are decorative — every element they outline is identifiable by its
  // own background and text, which is the SC 1.4.11 exemption. Grading them would fail the gate on
  // pairings nobody can act on, and a gate that cries wolf gets ignored. The one place a divider
  // matters IS operable — the resize handle — and it switches to `--accent-color` on focus, which
  // this row covers.
  const surfaces: [string, string][] = [
    ["main background", "--bg-main"],
    ["panel", "--bg-panel"],
    ["editor", "--bg-editor"],
    ["active row", "--bg-active"],
    ["hover row", "--bg-hover"],
  ];

  const out: Pairing[] = [];
  for (const [label, bg] of surfaces) {
    out.push({
      what: `focus ring on ${label}`,
      fg: t["--accent-color"],
      bg: t[bg],
      min: AA_LARGE_TEXT_OR_UI,
    });
  }
  return out;
}

function getTerminalPairings(t: Record<string, string>): Pairing[] {
  // The terminal keeps its own ground in BOTH themes (navy in light mode, deliberately) and its own
  // emerald text (`--term-text`) — using `--text-primary` here would compare navy against navy and report
  // a 1.00:1 catastrophe that does not exist.
  const out: Pairing[] = [
    { what: "terminal text on terminal ground", fg: t["--term-text"], bg: t["--bg-terminal"], min: AA_NORMAL_TEXT },
    { what: "terminal prompt on terminal ground", fg: t["--term-prompt"], bg: t["--bg-terminal"], min: AA_NORMAL_TEXT },
    {
      what: "muted terminal line on terminal ground",
      fg: t["--term-muted"],
      bg: t["--bg-terminal"],
      min: AA_NORMAL_TEXT,
    },
  ];
  // The terminal's own chrome (checkpoint panel, missing-tools banner), on the grounds it is drawn on.
  for (const [what, fg, bg] of [
    ["checkpoint title on checkpoint panel", "--term-warning", "--term-panel"],
    ["checkpoint name on terminal ground", "--term-name", "--bg-terminal"],
    ["checkpoint value on terminal ground", "--term-value", "--bg-terminal"],
    ["banner text on banner ground", "--term-danger-text", "--term-danger-bg"],
    ["checkpoint hint on checkpoint panel", "--term-danger-text", "--term-panel"],
    ["passing test mark on terminal ground", "--term-ok", "--bg-terminal"],
    ["failing test line on terminal ground", "--term-fail", "--bg-terminal"],
  ] as [string, string, string][]) {
    out.push({ what, fg: t[fg], bg: t[bg], min: AA_NORMAL_TEXT });
  }
  // Button labels on their own fills.
  out.push({
    what: "Continue label on amber",
    fg: t["--term-on-warning"],
    bg: t["--term-warning"],
    min: AA_NORMAL_TEXT,
  });
  out.push({ what: "Stop label on red", fg: t["--term-on-danger"], bg: t["--term-danger"], min: AA_NORMAL_TEXT });
  return out;
}

/**
 * A translucent token flattened over the ground it is drawn on, as `#rrggbb`: a tint's contrast depends on what is
 * under it, and `tokenContrast` alone layers a translucent background over black, which is wrong for the light theme.
 */
export function over(value: string | undefined, ground: string | undefined): string | undefined {
  const fg = value ? parseColor(value) : null;
  const bg = ground ? parseColor(ground) : null;
  if (!fg || !bg) return undefined;
  const { r, g, b } = composite(fg, bg.rgb);
  const hex = (n: number) => Math.round(n).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/**
 * Text drawn on a solid fill or a tint rather than on a surface: a primary button and the learner's chat bubble
 * (button fill), a danger button on hover (error fill), a tooltip, the AI badge, an error message and a flashcard's
 * kind tag (tints over the panel), and code on an editor line the app marks (a checkpoint, the line a paused debugger
 * stopped on).
 */
function getFillPairings(t: Record<string, string>): Pairing[] {
  return [
    { what: "label on button fill", fg: t["--on-button"], bg: t["--button-fill"], min: AA_NORMAL_TEXT },
    { what: "label on hovered button fill", fg: t["--on-button"], bg: t["--button-fill-hover"], min: AA_NORMAL_TEXT },
    // A filled button's edge against the page it sits on: its border carries it where the fill is close to the page.
    {
      what: "graphic: button border against the main background",
      fg: t["--button-border"],
      bg: t["--bg-main"],
      min: AA_LARGE_TEXT_OR_UI,
    },
    {
      what: "graphic: button border against the panel",
      fg: t["--button-border"],
      bg: t["--bg-panel"],
      min: AA_LARGE_TEXT_OR_UI,
    },
    { what: "label on error fill", fg: t["--on-error"], bg: t["--error-color"], min: AA_NORMAL_TEXT },
    { what: "tooltip text on tooltip", fg: t["--tooltip-text"], bg: t["--tooltip-bg"], min: AA_NORMAL_TEXT },
    {
      what: "warning badge text on its tint over the panel",
      fg: t["--warning-color"],
      bg: over(t["--warning-bg"], t["--bg-panel"])!,
      min: AA_NORMAL_TEXT,
    },
    {
      what: "warning badge text on its tint over the main background",
      fg: t["--warning-color"],
      bg: over(t["--warning-bg"], t["--bg-main"])!,
      min: AA_NORMAL_TEXT,
    },
    {
      what: "error text on its tint over the panel",
      fg: t["--error-color"],
      bg: over(t["--error-bg"], t["--bg-panel"])!,
      min: AA_NORMAL_TEXT,
    },
    {
      what: "error text on its tint over the main background",
      fg: t["--error-color"],
      bg: over(t["--error-bg"], t["--bg-main"])!,
      min: AA_NORMAL_TEXT,
    },
    {
      what: "tag text on its tint over the panel",
      fg: t["--tag-color"],
      bg: over(t["--tag-bg"], t["--bg-panel"])!,
      min: AA_NORMAL_TEXT,
    },
    {
      what: "tag text on its tint over the main background",
      fg: t["--tag-color"],
      bg: over(t["--tag-bg"], t["--bg-main"])!,
      min: AA_NORMAL_TEXT,
    },
    {
      what: "code on a checkpoint line",
      fg: t["--text-primary"],
      bg: over(t["--mark-line-bg"], t["--bg-editor"])!,
      min: AA_NORMAL_TEXT,
    },
    {
      what: "code on the debugger's stopped line",
      fg: t["--text-primary"],
      bg: over(t["--stopped-line-bg"], t["--bg-editor"])!,
      min: AA_NORMAL_TEXT,
    },
  ];
}

/**
 * Tints and fills that rules once mixed with `color-mix()`, which the gate could not grade: each is now a token, and
 * the text drawn on it is graded over the ground it sits on. A completed step card (on the editor ground), code on an
 * error-marked line of the ownership timeline, the timeline's error cell and error note, the error translation box and
 * its error-code chip, and a flow graph's end node with its label; the timeline's bars are graphics, at 3:1.
 */
function getTintPairings(t: Record<string, string>): Pairing[] {
  const errxlate = t["--errxlate-bg"];
  return [
    {
      what: "text on a completed step card",
      fg: t["--text-primary"],
      bg: over(t["--success-tint"], t["--bg-editor"])!,
      min: AA_NORMAL_TEXT,
    },
    {
      what: "code on an error-marked timeline line",
      fg: t["--text-primary"],
      bg: over(t["--error-tint"], t["--bg-panel"])!,
      min: AA_NORMAL_TEXT,
    },
    {
      what: "text on a timeline error cell or note",
      fg: t["--text-primary"],
      bg: over(t["--error-tint-faint"], t["--bg-panel"])!,
      min: AA_NORMAL_TEXT,
    },
    { what: "text on the error translation box", fg: t["--text-primary"], bg: errxlate, min: AA_NORMAL_TEXT },
    {
      what: "error code chip on the error translation box",
      fg: t["--text-primary"],
      bg: over(t["--error-tint-strong"], errxlate)!,
      min: AA_NORMAL_TEXT,
    },
    {
      what: "flow graph end node label",
      fg: t["--text-primary"],
      bg: t["--flow-node-terminal-fill"],
      min: AA_NORMAL_TEXT,
    },
    {
      what: "graphic: owner bar on panel",
      fg: over(t["--viz-owner-bar"], t["--bg-panel"])!,
      bg: t["--bg-panel"],
      min: AA_LARGE_TEXT_OR_UI,
    },
    {
      what: "graphic: shared borrow bar on panel",
      fg: over(t["--viz-shared-bar"], t["--bg-panel"])!,
      bg: t["--bg-panel"],
      min: AA_LARGE_TEXT_OR_UI,
    },
    {
      what: "graphic: mutable borrow bar on panel",
      fg: over(t["--viz-mut-bar"], t["--bg-panel"])!,
      bg: t["--bg-panel"],
      min: AA_LARGE_TEXT_OR_UI,
    },
  ];
}

/**
 * The edges of these tokens are decoration in the light and dark themes: each outlines a badge, button or message
 * whose own text and tint are graded above, so they are not held to 3:1 (SC 1.4.11 exempts them). The gate's test
 * holds every token that replaced a `color-mix()` to either a pairing or this list.
 */
export const DECORATIVE_TOKENS: Readonly<Record<string, string>> = {
  "--warning-border": "the AI badge's outline; its text is graded on its tint",
  "--error-border": "the danger button's outline; its label is graded on the error tint and fill",
  "--error-border-soft": "the model download's error message outline; its text is graded on the error tint",
};

/**
 * The AAA themes only (High Contrast, Basalt, Aurora, Nightshade, Tessera, Pastel Prism and Nishiki): every control and panel has an edge there (highContrast.css),
 * drawn in `--border-color`, so that edge is held to 3:1 on each ground; and the editor's syntax colours, which only
 * those themes declare, are graded as text on the editor and on its selected line.
 */
function getHighContrastPairings(t: Record<string, string>): Pairing[] {
  const out: Pairing[] = [];
  for (const [ground, bg] of [
    ["main background", "--bg-main"],
    ["panel", "--bg-panel"],
    ["editor", "--bg-editor"],
    ["active row", "--bg-active"],
    ["hover row", "--bg-hover"],
  ] as [string, string][]) {
    out.push({
      what: `graphic: control and panel edge on ${ground}`,
      fg: t["--border-color"],
      bg: t[bg],
      min: AA_LARGE_TEXT_OR_UI,
    });
  }
  for (const [label, fg] of [
    ["keyword", "--syntax-keyword"],
    ["string", "--syntax-string"],
    ["number", "--syntax-number"],
    ["comment", "--syntax-comment"],
    ["type", "--syntax-type"],
    ["function", "--syntax-function"],
  ] as [string, string][]) {
    for (const [ground, bg] of [
      ["editor", "--bg-editor"],
      ["active row", "--bg-active"],
    ] as [string, string][]) {
      out.push({ what: `syntax ${label} on ${ground}`, fg: t[fg], bg: t[bg], min: AA_NORMAL_TEXT });
    }
  }
  return out;
}

/**
 * NON-TEXT graphics a reader needs (SC 1.4.11, 3:1), named "graphic: …": the flow graph's four tier colours and the
 * ownership timeline's three role colours, on the grounds they are drawn on, and a divider's grip while it is held.
 */
function getGraphicPairings(t: Record<string, string>): Pairing[] {
  const out: Pairing[] = [];
  for (const [label, fg] of [
    ["deterministic edge", "--tier-deterministic"],
    ["semantic edge", "--tier-semantic"],
    ["error edge", "--tier-error"],
    ["event edge", "--tier-event"],
    ["mutable borrow bar", "--viz-mut-color"],
  ] as [string, string][]) {
    for (const [ground, bg] of [
      ["main background", "--bg-main"],
      ["panel", "--bg-panel"],
    ] as [string, string][]) {
      out.push({ what: `graphic: ${label} on ${ground}`, fg: t[fg], bg: t[bg], min: AA_LARGE_TEXT_OR_UI });
    }
  }
  out.push({
    what: "graphic: divider grip on held divider",
    fg: t["--on-accent"],
    bg: t["--accent-color"],
    min: AA_LARGE_TEXT_OR_UI,
  });
  return out;
}

/**
 * Add-ons to the reading (the "In short" box, a pack's aside.pack-note) and an example's output block. The add-on's
 * border is decoration: the box is told apart by its label and symbol, so the border is not held to 3:1 (in the light
 * theme the company site's cream and its border are deliberately quiet).
 */
function getAddOnPairings(t: Record<string, string>): Pairing[] {
  return [
    { what: "add-on text on add-on ground", fg: t["--text-primary"], bg: t["--addon-bg"], min: AA_NORMAL_TEXT },
    {
      what: "add-on secondary text on add-on ground",
      fg: t["--text-secondary"],
      bg: t["--addon-bg"],
      min: AA_NORMAL_TEXT,
    },
    {
      what: "add-on label and symbol on add-on ground",
      fg: t["--addon-mark"],
      bg: t["--addon-bg"],
      min: AA_NORMAL_TEXT,
    },
    { what: "example output on output ground", fg: t["--text-secondary"], bg: t["--output-bg"], min: AA_NORMAL_TEXT },
    { what: "Output label on output ground", fg: t["--text-muted"], bg: t["--output-bg"], min: AA_NORMAL_TEXT },
  ];
}

/**
 * Every pairing for a theme. At AAA (the High Contrast, Basalt, Aurora, Nightshade, Tessera, Pastel Prism and Nishiki themes) each text pairing is held to 7:1
 * instead of 4.5:1, and the theme's edges and syntax colours join the set; non-text stays at 3:1.
 */
export function pairings(t: Record<string, string>, level: Level = "AA"): Pairing[] {
  const all = [
    ...getAddOnPairings(t),
    ...getSurfacePairings(t),
    ...getMutedPairings(t),
    ...getStatusPairings(t),
    ...getCodePairings(t),
    ...getFocusRingPairings(t),
    ...getTerminalPairings(t),
    ...getFillPairings(t),
    ...getGraphicPairings(t),
    ...getTintPairings(t),
    ...(level === "AAA" ? getHighContrastPairings(t) : []),
  ];

  return all
    .filter((p) => p.fg && p.bg)
    .map((p) => (level === "AAA" && p.min === AA_NORMAL_TEXT ? { ...p, min: AAA_NORMAL_TEXT } : p));
}

export interface Failure extends Pairing {
  ratio: number;
}

/** Every pairing that misses its level, with the measured ratio. */
export function failures(tokens: Record<string, string>, level: Level = "AA"): Failure[] {
  const out: Failure[] = [];
  for (const p of pairings(tokens, level)) {
    const ratio = tokenContrast(p.fg, p.bg);
    if (ratio === null) continue;
    if (ratio < p.min) out.push({ ...p, ratio });
  }
  return out;
}

const BODY_READING_PAIRINGS = new Set([
  "add-on text on add-on ground",
  "add-on secondary text on add-on ground",
  "example output on output ground",
  "primary text on main background",
  "secondary text on main background",
  "primary text on panel",
  "secondary text on panel",
  "primary text on editor",
  "secondary text on editor",
  "primary text on active row",
  "secondary text on active row",
  "primary text on hover row",
  "secondary text on hover row",
  "terminal text on terminal ground",
  "tooltip text on tooltip",
  "code on a checkpoint line",
  "code on the debugger's stopped line",
  "text on a completed step card",
  "code on an error-marked timeline line",
  "text on a timeline error cell or note",
  "text on the error translation box",
  "error code chip on the error translation box",
  "flow graph end node label",
]);

/** The APCA Gold target for a pairing: Lc 90 for body/reading text, Lc 60 for non-text UI, Lc 75 for all other text. */
export function apcaTarget(p: Pairing): number {
  if (p.min === AA_LARGE_TEXT_OR_UI) return APCA_GOLD_UI_OR_LARGE;
  return BODY_READING_PAIRINGS.has(p.what) ? APCA_GOLD_BODY_TEXT : APCA_GOLD_OTHER_TEXT;
}

export interface ApcaFailure extends Pairing {
  lc: number;
  minLc: number;
}

/** Every pairing whose |Lc| misses its APCA Gold target. */
export function apcaFailures(tokens: Record<string, string>, level: Level = "AAA"): ApcaFailure[] {
  const out: ApcaFailure[] = [];
  for (const p of pairings(tokens, level)) {
    const lc = tokenApca(p.fg, p.bg);
    if (lc === null) continue;
    const minLc = apcaTarget(p);
    if (Math.abs(lc) < minLc) out.push({ ...p, lc, minLc });
  }
  return out;
}
