// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, useEffect } from "react";
import { mount, violations } from "./axeRender";
import {
  applyPreferenceClasses,
  resolveTextWeight,
  TEXT_WEIGHT_MEDIUM_CLASS,
  type DisplayPreferences,
} from "./prefClasses";
import { useAppPreferences } from "../features/app/useAppPreferences";
import {
  DEFAULT_DISPLAY_PREFS,
  DISPLAY_PREFS_KEY,
  parseDisplayPrefs,
  readDisplayPrefs,
  writeDisplayPrefs,
} from "../features/app/displayPrefs";
import { SettingsModal, type SettingsModalProps } from "../features/app/SettingsModal";
import indexCss from "../index.css?raw";
import fontsCssRaw from "../fonts.css?raw";

// Read with its whitespace folded, so a formatter's line breaks do not change what the test sees.
const fontsCss = fontsCssRaw.replace(/\s+/g, " ");

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.reject(new Error("no backend"))) }));

/** Text weight: Regular or Medium for running text, with a Theme default that is Medium in the six newer themes. */
let prefs: ReturnType<typeof useAppPreferences> | null = null;
function Probe({ onPrefs }: { onPrefs: (p: ReturnType<typeof useAppPreferences>) => void }) {
  const p = useAppPreferences();
  useEffect(() => onPrefs(p));
  return null;
}
const medium = () => document.body.classList.contains(TEXT_WEIGHT_MEDIUM_CLASS);
const noop = () => {};
const settingsProps: SettingsModalProps = {
  onClose: noop,
  theme: "basalt",
  setTheme: noop,
  fontSize: "normal",
  setFontSize: noop,
  readingFont: "inter",
  setReadingFont: noop,
  codeFont: "jetbrains-mono",
  setCodeFont: noop,
  textWeight: "theme",
  setTextWeight: noop,
  reducedMotion: false,
  setReducedMotion: noop,
  storyMode: "full",
  setStoryMode: noop,
  servingModel: null,
  isRagMode: false,
  setIsRagMode: noop,
  onDownloadModel: noop,
  onDeleteData: noop,
};

describe("the text weight", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    document.body.className = "";
    prefs = null;
  });

  it("defaults to the theme's weight: Medium in the six newer themes, Regular in Dark, Light and High Contrast", () => {
    expect(DEFAULT_DISPLAY_PREFS.textWeight).toBe("theme");
    for (const theme of ["basalt", "aurora", "nightshade", "pastel-prism", "tessera", "nishiki"] as const) {
      expect(resolveTextWeight("theme", theme), theme).toBe("medium");
    }
    for (const theme of ["dark", "light", "high-contrast"] as const)
      expect(resolveTextWeight("theme", theme)).toBe("regular");
    const at = (theme: DisplayPreferences["theme"]) => {
      applyPreferenceClasses({ ...DEFAULT_DISPLAY_PREFS, theme }, document.documentElement, document.body, true);
      return medium();
    };
    expect(at("basalt")).toBe(true);
    expect(at("nishiki")).toBe(true);
    expect(at("tessera")).toBe(true);
    expect(at("dark")).toBe(false);
    expect(at("light")).toBe(false);
    expect(at("high-contrast")).toBe(false);
    expect(at("system")).toBe(false);
  });

  it("follows the learner's own choice whatever the theme", () => {
    for (const theme of ["dark", "light", "high-contrast", "basalt"] as const) {
      expect(resolveTextWeight("medium", theme)).toBe("medium");
      expect(resolveTextWeight("regular", theme)).toBe("regular");
    }
    applyPreferenceClasses(
      { ...DEFAULT_DISPLAY_PREFS, theme: "basalt", textWeight: "regular" },
      document.documentElement,
      document.body,
    );
    expect(medium()).toBe(false);
    applyPreferenceClasses(
      { ...DEFAULT_DISPLAY_PREFS, theme: "light", textWeight: "medium" },
      document.documentElement,
      document.body,
    );
    expect(medium()).toBe(true);
  });

  it("is kept across a restart, and a value this version does not know falls back to the theme's", () => {
    writeDisplayPrefs({ ...DEFAULT_DISPLAY_PREFS, textWeight: "medium" });
    expect(readDisplayPrefs().textWeight).toBe("medium");
    expect(parseDisplayPrefs(JSON.stringify({ textWeight: "black" })).textWeight).toBe("theme");
    expect(parseDisplayPrefs(JSON.stringify({ textWeight: 500, theme: "basalt" }))).toEqual({
      ...DEFAULT_DISPLAY_PREFS,
      theme: "basalt",
    });
  });

  it("applies live from the preference, and the theme default moves with the theme", async () => {
    const app = await mount(
      <Probe
        onPrefs={(p) => {
          prefs = p;
        }}
      />,
    );
    await act(async () => prefs?.setTheme("basalt"));
    expect(medium()).toBe(true);
    await act(async () => prefs?.setTheme("dark"));
    expect(medium()).toBe(false);
    await act(async () => prefs?.setTextWeight("medium"));
    expect(medium()).toBe(true);
    expect(JSON.parse(localStorage.getItem(DISPLAY_PREFS_KEY) ?? "{}").textWeight).toBe("medium");
    await act(async () => prefs?.setTheme("basalt"));
    await act(async () => prefs?.setTextWeight("regular"));
    expect(medium()).toBe(false);
    await app.unmount();
  });

  it("is a named group of three radio buttons in Settings > Display, with its hint, and passes axe", async () => {
    const { container, unmount } = await mount(<SettingsModal {...settingsProps} />);
    const group = [...container.querySelectorAll("fieldset")].find(
      (f) => f.querySelector("legend")?.textContent === "Text weight",
    );
    expect(group).toBeDefined();
    const radios = [...group!.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios.map((r) => r.labels?.[0]?.textContent)).toEqual(["Theme default", "Regular", "Medium"]);
    expect(radios[0].checked).toBe(true);
    const hint = document.getElementById(group!.getAttribute("aria-describedby") ?? "");
    expect(hint?.textContent).toBe(
      "Theme default is Medium in Basalt, Aurora, Nightshade, Pastel Prism, Tessera and Nishiki, and Regular in Light, Dark and High Contrast.",
    );
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("sets 500 through one variable that body text and controls read, and no shorthand drops it", () => {
    expect(indexCss).toMatch(/body\.text-weight-medium\s*\{[^}]*--text-weight:\s*500/);
    expect(indexCss).toMatch(/body\s*\{[^}]*font-weight:\s*var\(--text-weight\)/);
    expect(indexCss).toMatch(/:where\(button, input, select, textarea\)\s*\{[^}]*font-weight:\s*var\(--text-weight\)/);
    // A `font:` shorthand resets the weight to 400, so each one names the variable or inherits.
    for (const m of indexCss.matchAll(/[\s;{]font:\s*([^;]+);/g))
      expect(m[1]).toMatch(/^inherit$|var\(--text-weight\)/);
    // Nothing is set to a fixed regular weight that Medium could not reach.
    expect(indexCss).not.toMatch(/font-weight:\s*(400|normal)\b/);
  });

  it("has a true 500 face in every font but OpenDyslexic, which is kept from a synthesised bold", () => {
    const covers500 = (family: string) =>
      [
        ...fontsCss.matchAll(
          new RegExp(`font-family: "${family}";[^}]*font-weight: (\\d+)(?: (\\d+))?; font-style: normal`, "g"),
        ),
      ].some(([, lo, hi]) => (hi ? +lo <= 500 && 500 <= +hi : +lo === 500));
    for (const family of [
      "Inter",
      "JetBrains Mono",
      "Atkinson Hyperlegible Next",
      "Atkinson Hyperlegible Mono",
      "Lexend",
      "Source Serif 4",
    ]) {
      expect(covers500(family), family).toBe(true);
    }
    expect(covers500("OpenDyslexic")).toBe(false);
    expect(indexCss).toMatch(
      /body\.text-weight-medium\.reading-font-opendyslexic\s*\{[^}]*font-synthesis-weight:\s*none/,
    );
  });
});
