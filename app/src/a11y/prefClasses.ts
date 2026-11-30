/** The CSS class contract for user display preferences — pinned in ONE place.
 *
 * The first hands-on MVP test found every top-bar preference control dead: theme, font size,
 * dyslexia font and reduced motion all wrote React state into class names on `.app-container`
 * (`light-mode`, `font-large`, `dyslexia-friendly`, `reduced-motion`) while `index.css` declared
 * its overrides against DIFFERENT names on DIFFERENT elements (`:root.light-mode`,
 * `body.font-scale-large`, `body.dyslexia-mode`, `.reduced-motion-active`). Nothing matched, so
 * every control was a silent no-op — and no gate saw it, because the contrast gate checks palette
 * VALUES, not whether a palette is reachable.
 *
 * The contract therefore lives here as data, is applied from here, and is tested against
 * `index.css` (see prefClasses.test.ts): every class this module writes must appear as a selector
 * in the stylesheet. Renaming a class in CSS without updating this map fails the suite instead of
 * silently killing a control.
 */

import type { Theme, FontSize, ResolvedTheme } from "../types";
import { resolveTheme } from "./systemTheme";

/** Classes applied to `<html>` (`:root` in CSS terms). */
export const ROOT_CLASSES = {
  lightTheme: "light-mode",
  // The app's own high-contrast palette (index.css `:root.high-contrast-mode`, rules in highContrast.css).
  highContrastTheme: "high-contrast-mode",
  // Basalt, a warm dark-stone palette held to the same standard (index.css `:root.basalt-mode`, the same rules).
  basaltTheme: "basalt-mode",
  // Aurora, a deep indigo palette with aurora colours, held to the same standard (index.css `:root.aurora-mode`).
  auroraTheme: "aurora-mode",
  // Nightshade, a polar night-sky palette with boreal accents held to WCAG 2.2 AAA and APCA Gold (index.css `:root.nightshade-mode`).
  nightshadeTheme: "nightshade-mode",
  // Pastel Prism, a light lime-and-pink palette held to AAA and APCA Gold (index.css `:root.pastel-prism-mode`).
  pastelPrismTheme: "pastel-prism-mode", // Tessera, a Byzantine mosaic and stained-glass palette held to WCAG 2.2 AAA and APCA Gold (index.css `:root.tessera-mode`).
  tesseraTheme: "tessera-mode", // Nishiki, a light woodblock-print palette of sumi ink on washi, held to WCAG 2.2 AAA and APCA Gold (index.css `:root.nishiki-mode`).
  nishikiTheme: "nishiki-mode",
  reducedMotion: "reduced-motion-active",
  // Also applied to body (for the --base-font-size consumers); the :root copy is what scales
  // rem-sized text, which is most of the UI.
  fontScaleLarge: "font-scale-large",
  fontScaleLarger: "font-scale-larger",
  fontScaleLargest: "font-scale-largest",
} as const;

/** Classes applied to `<body>`. */
export const BODY_CLASSES = {
  fontScaleNormal: "font-scale-normal",
  fontScaleLarge: "font-scale-large",
  fontScaleLarger: "font-scale-larger",
  fontScaleLargest: "font-scale-largest",
} as const;

/** The reading font (everything but code) and the code font (editor, terminal, code blocks). Settings offers these. */
export type ReadingFont = "inter" | "atkinson" | "lexend" | "opendyslexic" | "source-serif";
export type CodeFont = "jetbrains-mono" | "atkinson-mono" | "ibm-plex-mono" | "cascadia-mono" | "source-code-pro";
export const READING_FONTS: readonly ReadingFont[] = ["inter", "atkinson", "lexend", "opendyslexic", "source-serif"];
export const CODE_FONTS: readonly CodeFont[] = [
  "jetbrains-mono",
  "atkinson-mono",
  "ibm-plex-mono",
  "cascadia-mono",
  "source-code-pro",
];

/** The `<body>` class each font choice sets, which index.css turns into --font-sans / --font-mono. The defaults
 *  (Inter, JetBrains Mono) declare nothing: they are the :root values. */
export const READING_FONT_CLASSES: Record<ReadingFont, string | null> = {
  inter: null,
  atkinson: "reading-font-atkinson",
  lexend: "reading-font-lexend",
  opendyslexic: "reading-font-opendyslexic",
  "source-serif": "reading-font-source-serif",
};
export const CODE_FONT_CLASSES: Record<CodeFont, string | null> = {
  "jetbrains-mono": null,
  "atkinson-mono": "code-font-atkinson-mono",
  "ibm-plex-mono": "code-font-ibm-plex-mono",
  "cascadia-mono": "code-font-cascadia-mono",
  "source-code-pro": "code-font-source-code-pro",
};

/** The weight of running text. Theme follows the theme (Medium in the six newer themes, Regular in Light, Dark and High
 *  Contrast); the other two are
 *  the learner's own choice and win over any theme. */
export type TextWeight = "theme" | "regular" | "medium";
export const TEXT_WEIGHTS: readonly TextWeight[] = ["theme", "regular", "medium"];

/** The `<body>` class Medium sets, which index.css turns into --text-weight: 500. Regular declares nothing. */
export const TEXT_WEIGHT_MEDIUM_CLASS = "text-weight-medium";

/** Regular or Medium, once Theme has been looked up against the theme on screen. */
export function resolveTextWeight(weight: TextWeight, theme: ResolvedTheme): "regular" | "medium" {
  if (weight !== "theme") return weight;
  return MEDIUM_THEMES.has(theme) ? "medium" : "regular";
}

/** The themes whose own weight is Medium: Basalt first, then the newer themes to match it. */
export const MEDIUM_THEMES: ReadonlySet<ResolvedTheme> = new Set<ResolvedTheme>([
  "basalt",
  "aurora",
  "nightshade",
  "pastel-prism",
  "tessera",
  "nishiki",
]);

export interface DisplayPreferences {
  theme: Theme;
  fontSize: FontSize;
  readingFont: ReadingFont;
  codeFont: CodeFont;
  textWeight: TextWeight;
  reducedMotion: boolean;
}

/** The root font-size each scale resolves to. Large mirrors `:root.font-scale-large` in index.css. */
export const ROOT_FONT_SIZE = { normal: "", large: "18px", larger: "24px", largest: "32px" } as const;

/** The one piece of DOM this module needs — injectable so the suite runs without a DOM shim. */
export interface ClassListTarget {
  classList: { toggle(cls: string, force: boolean): unknown };
  style?: { fontSize: string };
}

/** Write the preference state onto the elements the stylesheet actually targets. `systemDark` is the system's
 *  light or dark setting, which the System theme follows. */
export function applyPreferenceClasses(
  prefs: DisplayPreferences,
  root: ClassListTarget = document.documentElement,
  body: ClassListTarget = document.body,
  systemDark = true,
): void {
  const resolved = resolveTheme(prefs.theme, systemDark);
  root.classList.toggle(ROOT_CLASSES.lightTheme, resolved === "light");
  root.classList.toggle(ROOT_CLASSES.highContrastTheme, resolved === "high-contrast");
  root.classList.toggle(ROOT_CLASSES.basaltTheme, resolved === "basalt");
  root.classList.toggle(ROOT_CLASSES.auroraTheme, resolved === "aurora");
  root.classList.toggle(ROOT_CLASSES.nightshadeTheme, resolved === "nightshade");
  root.classList.toggle(ROOT_CLASSES.pastelPrismTheme, resolved === "pastel-prism");
  root.classList.toggle(ROOT_CLASSES.tesseraTheme, resolved === "tessera");
  root.classList.toggle(ROOT_CLASSES.nishikiTheme, resolved === "nishiki");
  root.classList.toggle(ROOT_CLASSES.reducedMotion, prefs.reducedMotion);
  root.classList.toggle(ROOT_CLASSES.fontScaleLarge, prefs.fontSize === "large");
  root.classList.toggle(ROOT_CLASSES.fontScaleLarger, prefs.fontSize === "larger");
  root.classList.toggle(ROOT_CLASSES.fontScaleLargest, prefs.fontSize === "largest");
  // Belt and braces: the class-based `:root.font-scale-large` rule is the declarative contract,
  // but WebKit-family engines have been observed NOT re-resolving rem units when the root's
  // font-size changes via a class match (measured: root computed 18px, 1rem descendants still
  // 16px). An inline font-size on the root element invalidates rem in every engine tested, so the
  // module sets it too — same source of truth, one line, no engine roulette.
  if (root.style) {
    root.style.fontSize = ROOT_FONT_SIZE[prefs.fontSize] ?? "";
  }
  for (const font of READING_FONTS) {
    const cls = READING_FONT_CLASSES[font];
    if (cls) body.classList.toggle(cls, prefs.readingFont === font);
  }
  for (const font of CODE_FONTS) {
    const cls = CODE_FONT_CLASSES[font];
    if (cls) body.classList.toggle(cls, prefs.codeFont === font);
  }
  body.classList.toggle(TEXT_WEIGHT_MEDIUM_CLASS, resolveTextWeight(prefs.textWeight, resolved) === "medium");
  body.classList.toggle(BODY_CLASSES.fontScaleNormal, prefs.fontSize === "normal");
  body.classList.toggle(BODY_CLASSES.fontScaleLarge, prefs.fontSize === "large");
  body.classList.toggle(BODY_CLASSES.fontScaleLarger, prefs.fontSize === "larger");
  body.classList.toggle(BODY_CLASSES.fontScaleLargest, prefs.fontSize === "largest");
}
