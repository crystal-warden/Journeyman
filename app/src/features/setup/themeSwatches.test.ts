import { describe, expect, it } from "vitest";
import css from "../../index.css?raw";
import { THEMES } from "../app/displayPrefs";
import { ROOT_CLASSES } from "../../a11y/prefClasses";
import { THEME_CHOICES, THEME_SWATCHES, swatchesFor } from "./themeSwatches";
import appSrc from "../../App.tsx?raw";
import prefsSrc from "../app/useAppPreferences.ts?raw";

/** The rules a theme's class holds in index.css: from its selector to the next top-level rule that starts a theme. */
function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start, `${selector} in index.css`).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("\n}", start));
}

const CLASS_OF: Record<string, string | null> = {
  dark: null,
  light: ROOT_CLASSES.lightTheme,
  "high-contrast": ROOT_CLASSES.highContrastTheme,
  basalt: ROOT_CLASSES.basaltTheme,
  aurora: ROOT_CLASSES.auroraTheme,
  nightshade: ROOT_CLASSES.nightshadeTheme,
  "pastel-prism": ROOT_CLASSES.pastelPrismTheme,
  tessera: ROOT_CLASSES.tesseraTheme,
  nishiki: ROOT_CLASSES.nishikiTheme,
};

describe("the setup's theme previews", () => {
  it("offers every theme the app has", () => {
    expect([...THEME_CHOICES.map((t) => t.value)].sort()).toEqual([...THEMES].sort());
  });

  it("draws each theme in the colours index.css gives it", () => {
    for (const [theme, swatch] of Object.entries(THEME_SWATCHES)) {
      const cls = CLASS_OF[theme];
      const rules = block(cls ? `:root.${cls}` : ":root");
      const value = (name: string) => rules.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1]?.toLowerCase();
      expect({
        theme,
        page: value("bg-main"),
        panel: value("bg-panel"),
        text: value("text-primary"),
        accent: value("accent-color"),
      }).toEqual({
        theme,
        page: swatch.page,
        panel: swatch.panel,
        text: swatch.text,
        accent: swatch.accent,
      });
    }
  });

  it("shows System as the dark and the light palette together", () => {
    expect(swatchesFor("system")).toEqual([THEME_SWATCHES.dark, THEME_SWATCHES.light]);
    expect(swatchesFor("basalt")).toEqual([THEME_SWATCHES.basalt]);
  });
});

describe("the setup's wiring", () => {
  it("is remembered once finished, and Help, Run Setup Again shows it again", () => {
    expect(prefsSrc).toContain('"journeyman.setupDone"');
    expect(appSrc).toContain('"help.setup": () => prefs.runSetupAgain()');
    expect(appSrc).toContain("prefs.finishSetup()");
  });

  it("never starts a download by itself: only the Download button calls the starter", () => {
    const wiring = appSrc.slice(appSrc.indexOf("<SetupScreen"), appSrc.indexOf("/>", appSrc.indexOf("<SetupScreen")));
    expect(wiring.match(/handleStartDownload/g)?.length).toBe(1);
    expect(wiring).toContain("onDownload=");
  });
});
