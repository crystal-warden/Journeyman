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

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.reject(new Error("no backend"))) }));

/** Nightshade: a sixth Theme choice, polar night-plum with boreal ribbon accents, held to WCAG 2.2 AAA and APCA Gold. */
let prefs: ReturnType<typeof useAppPreferences> | null = null;
function Probe({ onPrefs }: { onPrefs: (p: ReturnType<typeof useAppPreferences>) => void }) {
  const p = useAppPreferences();
  useEffect(() => onPrefs(p));
  return null;
}
const root = () => document.documentElement.classList;

describe("the Nightshade theme", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    prefs = null;
  });

  it("is a choice that is saved and read back, and never follows the system", () => {
    expect(parseDisplayPrefs(JSON.stringify({ theme: "nightshade" })).theme).toBe("nightshade");
    expect(resolveTheme("nightshade", true)).toBe("nightshade");
    expect(resolveTheme("nightshade", false)).toBe("nightshade");
  });

  it("sets its class on the root, and only its class", () => {
    const nightshade: DisplayPreferences = { ...DEFAULT_DISPLAY_PREFS, theme: "nightshade" };
    applyPreferenceClasses(nightshade, document.documentElement, document.body, false);
    expect(root().contains(ROOT_CLASSES.nightshadeTheme)).toBe(true);
    expect(root().contains(ROOT_CLASSES.basaltTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.highContrastTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.lightTheme)).toBe(false);
    applyPreferenceClasses({ ...nightshade, theme: "basalt" }, document.documentElement, document.body, false);
    expect(root().contains(ROOT_CLASSES.nightshadeTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.basaltTheme)).toBe(true);
    // The class is the one the stylesheet's token block and rules are written against.
    expect(indexCss).toMatch(/^:root\.nightshade-mode \{/m);
    expect(hcCss).toContain(":root.nightshade-mode");
  });

  it("applies live from the preference and is kept across a restart", async () => {
    const app = await mount(
      <Probe
        onPrefs={(p) => {
          prefs = p;
        }}
      />,
    );
    await act(async () => prefs?.setTheme("nightshade"));
    expect(prefs?.resolvedTheme).toBe("nightshade");
    expect(root().contains("nightshade-mode")).toBe(true);
    expect(JSON.parse(localStorage.getItem(DISPLAY_PREFS_KEY) ?? "{}").theme).toBe("nightshade");
    await act(async () => prefs?.setTheme("dark"));
    expect(root().contains("nightshade-mode")).toBe(false);
    await app.unmount();
  });

  it("is offered in Settings, in View > Theme and among the toolbar's options", () => {
    const noop = () => {};
    const html = renderToStaticMarkup(
      <SettingsModal
        onClose={noop}
        theme="nightshade"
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
    expect(html).toMatch(/id="settings-theme-nightshade"[^>]*checked/);
    const item = menuActions().find((i) => i.id === "view.theme.nightshade");
    expect(item?.label).toBe("Nightshade");
    expect(item?.check).toBe(true);
    expect(toolbarActions("options").map((a) => a.id)).toContain("view.theme.nightshade");
  });

  it("takes every High Contrast rule: the edges, the focus ring and the marks that are not colour alone", () => {
    // Each rule of the app's High Contrast theme names Nightshade beside it, selector for selector, so Nightshade draws an edge on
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
      const nightshade = parts
        .filter((s) => s.startsWith(":root.nightshade-mode"))
        .map((s) => s.replace(":root.nightshade-mode", ""));
      expect(nightshade, sel).toEqual(hc);
    }
  });

  it("changes colours only: its token block holds no rule that hides or replaces a word or an icon", () => {
    const block = indexCss.slice(indexCss.indexOf(":root.nightshade-mode {"));
    const body = block.slice(block.indexOf("{") + 1, block.indexOf("\n}")).replace(/\/\*[\s\S]*?\*\//g, "");
    const lines = body
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    expect(lines.length).toBeGreaterThan(80);
    for (const line of lines) expect(line, "an Nightshade line that is not a token").toMatch(/^--[\w-]+\s*:[^;]+;$/);
  });
});
