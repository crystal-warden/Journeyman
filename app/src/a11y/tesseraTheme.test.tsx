// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, useEffect } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { mount } from "./axeRender";
import { resolveTheme } from "./systemTheme";
import { applyPreferenceClasses, ROOT_CLASSES, type DisplayPreferences } from "./prefClasses";
import { useAppPreferences } from "../features/app/useAppPreferences";
import { DEFAULT_DISPLAY_PREFS, DISPLAY_PREFS_KEY, parseDisplayPrefs } from "../features/app/displayPrefs";
import { SettingsModal } from "../features/app/SettingsModal";
import { menuActions, toolbarActions } from "../menu/menuTable";
import indexCss from "../index.css?raw";
import hcCss from "../highContrast.css?raw";
import ideSrcRaw from "../features/editor/IdePanel.tsx?raw";

// Read with its whitespace folded, so a formatter's line breaks do not change what the test sees.
const ideSrc = ideSrcRaw.replace(/\s+/g, " ");

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.reject(new Error("no backend"))) }));

/** Tessera: an eighth Theme choice, stained glass and Byzantine mosaic set in dark iron-lead cames, held to WCAG 2.2 AAA and APCA Gold. */
let prefs: ReturnType<typeof useAppPreferences> | null = null;
function Probe({ onPrefs }: { onPrefs: (p: ReturnType<typeof useAppPreferences>) => void }) {
  const p = useAppPreferences();
  useEffect(() => onPrefs(p));
  return null;
}
const root = () => document.documentElement.classList;

describe("the Tessera theme", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    prefs = null;
  });

  it("is a choice that is saved and read back, and never follows the system", () => {
    expect(parseDisplayPrefs(JSON.stringify({ theme: "tessera" })).theme).toBe("tessera");
    expect(resolveTheme("tessera", true)).toBe("tessera");
    expect(resolveTheme("tessera", false)).toBe("tessera");
  });

  it("sets its class on the root, and only its class", () => {
    const tessera: DisplayPreferences = { ...DEFAULT_DISPLAY_PREFS, theme: "tessera" };
    applyPreferenceClasses(tessera, document.documentElement, document.body, false);
    expect(root().contains(ROOT_CLASSES.tesseraTheme)).toBe(true);
    expect(root().contains(ROOT_CLASSES.basaltTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.auroraTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.nightshadeTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.highContrastTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.lightTheme)).toBe(false);
    applyPreferenceClasses({ ...tessera, theme: "basalt" }, document.documentElement, document.body, false);
    expect(root().contains(ROOT_CLASSES.tesseraTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.basaltTheme)).toBe(true);
    // The class is the one the stylesheet's token block and rules are written against.
    expect(indexCss).toMatch(/^:root\.tessera-mode \{/m);
    expect(hcCss).toContain(":root.tessera-mode");
  });

  it("applies live from the preference and is kept across a restart", async () => {
    const app = await mount(
      <Probe
        onPrefs={(p) => {
          prefs = p;
        }}
      />,
    );
    await act(async () => prefs?.setTheme("tessera"));
    expect(prefs?.resolvedTheme).toBe("tessera");
    expect(root().contains("tessera-mode")).toBe(true);
    expect(JSON.parse(localStorage.getItem(DISPLAY_PREFS_KEY) ?? "{}").theme).toBe("tessera");
    await act(async () => prefs?.setTheme("dark"));
    expect(root().contains("tessera-mode")).toBe(false);
    await app.unmount();
  });

  it("is offered in Settings, in View > Theme and among the toolbar's options", () => {
    const noop = () => {};
    const html = renderToStaticMarkup(
      <SettingsModal
        onClose={noop}
        theme="tessera"
        setTheme={noop}
        fontSize="normal"
        setFontSize={noop}
        readingFont="inter"
        setReadingFont={noop}
        codeFont="jetbrains-mono"
        setCodeFont={noop}
        textWeight="theme"
        setTextWeight={noop}
        reducedMotion={false}
        setReducedMotion={noop}
        storyMode="full"
        setStoryMode={noop}
        servingModel={null}
        isRagMode={false}
        setIsRagMode={noop}
        onDownloadModel={noop}
        onDeleteData={noop}
      />,
    );
    expect(html).toMatch(/id="settings-theme-tessera"[^>]*checked/);
    const item = menuActions().find((i) => i.id === "view.theme.tessera");
    expect(item?.label).toBe("Tessera");
    expect(item?.check).toBe(true);
    expect(toolbarActions("options").map((a) => a.id)).toContain("view.theme.tessera");
  });

  it("draws the editor from the theme's tokens instead of One Dark", () => {
    expect(ideSrc).toMatch(/theme === "tessera" \? highContrastEditor/);
  });

  it("takes every High Contrast rule: the edges, the focus ring and the marks that are not colour alone", () => {
    // Each rule of the app's High Contrast theme names Tessera beside it, selector for selector, so Tessera draws an edge on
    // every control and panel, underlines links, bolds and underlines the selected tab, and dashes a disabled control.
    const own = hcCss.slice(hcCss.indexOf(":root.high-contrast-mode .panel-column"));
    const rules = [...own.matchAll(/([^{}]+)\{[^}]*\}/g)].map((m) => m[1].replace(/\/\*[\s\S]*?\*\//g, ""));
    expect(rules.length).toBeGreaterThan(10);
    for (const sel of rules) {
      const parts = sel
        .split(",\n")
        .map((s) => s.replace(/\s+/g, " ").trim())
        .filter(Boolean);
      const hc = parts
        .filter((s) => s.startsWith(":root.high-contrast-mode"))
        .map((s) => s.replace(":root.high-contrast-mode", ""));
      const tessera = parts
        .filter((s) => s.startsWith(":root.tessera-mode"))
        .map((s) => s.replace(":root.tessera-mode", ""));
      expect(tessera, sel).toEqual(hc);
    }
  });

  it("changes colours only: its token block holds no rule that hides or replaces a word or an icon", () => {
    const block = indexCss.slice(indexCss.indexOf(":root.tessera-mode {"));
    const body = block.slice(block.indexOf("{") + 1, block.indexOf("\n}")).replace(/\/\*[\s\S]*?\*\//g, "");
    const lines = body
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    expect(lines.length).toBeGreaterThan(80);
    for (const line of lines) expect(line, "a Tessera line that is not a token").toMatch(/^--[\w-]+\s*:[^;]+;$/);
  });
});
