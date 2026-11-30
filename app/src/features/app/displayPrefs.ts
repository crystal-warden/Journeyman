/**
 * The learner's display preferences (theme, text size, reading and code fonts, text weight, reduced
 * motion), kept in
 * localStorage so they survive a restart and reach every window.
 *
 * Until the menu bar, these were React state alone: set from the header's toggles and lost on every
 * launch. They are preferences, not records (records/store.ts draws that line), so localStorage is the
 * right home: losing one costs a click. Another window of the app writing the key fires a `storage`
 * event here, which is how a change made in one window shows in the other at once; the window that
 * made the change already holds it in state.
 */

import type { Theme, FontSize } from "../../types";
import {
  READING_FONTS,
  CODE_FONTS,
  TEXT_WEIGHTS,
  type DisplayPreferences,
  type ReadingFont,
  type CodeFont,
  type TextWeight,
} from "../../a11y/prefClasses";

export const DISPLAY_PREFS_KEY = "journeyman.displayPrefs.v1";

// A new profile follows the system's light or dark setting; a choice saved before System existed stays as saved.
export const DEFAULT_DISPLAY_PREFS: DisplayPreferences = {
  theme: "system",
  fontSize: "normal",
  readingFont: "inter",
  codeFont: "jetbrains-mono",
  textWeight: "theme",
  reducedMotion: false,
};

export const THEMES: readonly Theme[] = [
  "system",
  "dark",
  "light",
  "high-contrast",
  "basalt",
  "aurora",
  "nightshade",
  "pastel-prism",
  "tessera",
  "nishiki",
];
export const FONT_SIZES: readonly FontSize[] = ["normal", "large", "larger", "largest"];

/** The part of Storage this module uses, so the suite can pass a stand-in. */
export interface PrefStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): PrefStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** Parse a stored value, keeping each field only if it is one this version knows; the rest default. */
export function parseDisplayPrefs(raw: string | null): DisplayPreferences {
  if (!raw) return { ...DEFAULT_DISPLAY_PREFS };
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { ...DEFAULT_DISPLAY_PREFS };
  }
  if (!data || typeof data !== "object") return { ...DEFAULT_DISPLAY_PREFS };
  return {
    theme: THEMES.includes(data.theme as Theme) ? (data.theme as Theme) : DEFAULT_DISPLAY_PREFS.theme,
    fontSize: FONT_SIZES.includes(data.fontSize as FontSize)
      ? (data.fontSize as FontSize)
      : DEFAULT_DISPLAY_PREFS.fontSize,
    // An older version stored a yes/no "dyslexia-friendly font": yes becomes OpenDyslexic as the reading font.
    readingFont: READING_FONTS.includes(data.readingFont as ReadingFont)
      ? (data.readingFont as ReadingFont)
      : data.dyslexiaFont === true
        ? "opendyslexic"
        : DEFAULT_DISPLAY_PREFS.readingFont,
    codeFont: CODE_FONTS.includes(data.codeFont as CodeFont)
      ? (data.codeFont as CodeFont)
      : DEFAULT_DISPLAY_PREFS.codeFont,
    textWeight: TEXT_WEIGHTS.includes(data.textWeight as TextWeight)
      ? (data.textWeight as TextWeight)
      : DEFAULT_DISPLAY_PREFS.textWeight,
    reducedMotion: typeof data.reducedMotion === "boolean" ? data.reducedMotion : DEFAULT_DISPLAY_PREFS.reducedMotion,
  };
}

export function readDisplayPrefs(storage: PrefStorage | null = defaultStorage()): DisplayPreferences {
  try {
    return parseDisplayPrefs(storage?.getItem(DISPLAY_PREFS_KEY) ?? null);
  } catch {
    return { ...DEFAULT_DISPLAY_PREFS };
  }
}

export function writeDisplayPrefs(prefs: DisplayPreferences, storage: PrefStorage | null = defaultStorage()): void {
  try {
    storage?.setItem(DISPLAY_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage unavailable: the choice still applies for this session.
  }
}

/** The part of a `storage` event this module reads. A null key means the whole store was cleared. */
export interface StorageChange {
  key: string | null;
  newValue?: string | null;
}

/** The part of `window` this module listens on. */
export interface StorageEventSource {
  addEventListener(type: "storage", listener: (e: StorageChange) => void): void;
  removeEventListener(type: "storage", listener: (e: StorageChange) => void): void;
}

/**
 * Call `onChange` with the new preferences whenever another window changes them (or clears storage, as
 * Delete My Data does). Returns the unsubscribe.
 */
export function subscribeDisplayPrefs(
  onChange: (prefs: DisplayPreferences) => void,
  source: StorageEventSource | null = typeof window === "undefined" ? null : (window as unknown as StorageEventSource),
): () => void {
  if (!source) return () => {};
  const listener = (e: StorageChange) => {
    if (e.key === DISPLAY_PREFS_KEY) onChange(parseDisplayPrefs(e.newValue ?? null));
    else if (e.key === null) onChange({ ...DEFAULT_DISPLAY_PREFS });
  };
  source.addEventListener("storage", listener);
  return () => source.removeEventListener("storage", listener);
}
