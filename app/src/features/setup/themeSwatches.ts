import type { FontSize, Theme } from "../../types";
import swatchData from "./themeSwatches.json";

/**
 * What each theme looks like, for the small preview in the first-run setup: the page, the panel on it, the text and the
 * accent (the focus ring and links), as index.css sets them under the theme's class, kept in themeSwatches.json (a
 * component source writes no colour of its own). A test holds these to the
 * stylesheet, so a palette that changes there fails here instead of drifting. System shows the dark and the light
 * palette side by side, since which one it is depends on the computer's own setting.
 */
export interface Swatch {
  page: string;
  panel: string;
  text: string;
  accent: string;
}

const SWATCHES = swatchData as Record<Exclude<Theme, "system">, Swatch>;
const DARK = SWATCHES.dark;
const LIGHT = SWATCHES.light;

export const THEME_SWATCHES: Record<Exclude<Theme, "system">, Swatch> = SWATCHES;

/** The themes in the order Settings lists them, with the names it gives them. */
export const THEME_CHOICES: { value: Theme; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "high-contrast", label: "High Contrast" },
  { value: "basalt", label: "Basalt" },
  { value: "aurora", label: "Aurora" },
  { value: "nightshade", label: "Nightshade" },
  { value: "pastel-prism", label: "Pastel Prism" },
  { value: "tessera", label: "Tessera" },
  { value: "nishiki", label: "Nishiki" },
];

/** The swatches a theme's preview draws: one, or the dark and light pair for System. */
export function swatchesFor(theme: Theme): Swatch[] {
  return theme === "system" ? [DARK, LIGHT] : [THEME_SWATCHES[theme]];
}

/** The text sizes in the order Settings lists them, with the names it gives them. */
export const TEXT_SIZE_CHOICES: { value: FontSize; label: string }[] = [
  { value: "normal", label: "Actual size" },
  { value: "large", label: "Large" },
  { value: "larger", label: "150%" },
  { value: "largest", label: "200%" },
];
