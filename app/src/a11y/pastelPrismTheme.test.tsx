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

/** Pastel Prism: the light lime-and-pink palette, held to WCAG 2.2 AAA and APCA Gold. */
let prefs: ReturnType<typeof useAppPreferences> | null = null;
function Probe({ onPrefs }: { onPrefs: (p: ReturnType<typeof useAppPreferences>) => void }) {
  const p = useAppPreferences();
  useEffect(() => onPrefs(p));
  return null;
}
const root = () => document.documentElement.classList;

describe("the Pastel Prism theme", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    prefs = null;
  });

  it("is a choice that is saved and read back, and never follows the system", () => {
    expect(parseDisplayPrefs(JSON.stringify({ theme: "pastel-prism" })).theme).toBe("pastel-prism");
    expect(resolveTheme("pastel-prism", true)).toBe("pastel-prism");
    expect(resolveTheme("pastel-prism", false)).toBe("pastel-prism");
  });

  it("sets its class on the root, and only its class", () => {
    const prism: DisplayPreferences = { ...DEFAULT_DISPLAY_PREFS, theme: "pastel-prism" };
    applyPreferenceClasses(prism, document.documentElement, document.body, false);
    expect(root().contains(ROOT_CLASSES.pastelPrismTheme)).toBe(true);
    expect(root().contains(ROOT_CLASSES.basaltTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.highContrastTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.lightTheme)).toBe(false);
    applyPreferenceClasses({ ...prism, theme: "basalt" }, document.documentElement, document.body, false);
    expect(root().contains(ROOT_CLASSES.pastelPrismTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.basaltTheme)).toBe(true);
    // The class is the one the stylesheet's token block and rules are written against.
    expect(indexCss).toMatch(/^:root\.pastel-prism-mode \{/m);
    expect(hcCss).toContain(":root.pastel-prism-mode");
  });

  it("applies live from the preference and is kept across a restart", async () => {
    const app = await mount(
      <Probe
        onPrefs={(p) => {
          prefs = p;
        }}
      />,
    );
    await act(async () => prefs?.setTheme("pastel-prism"));
    expect(prefs?.resolvedTheme).toBe("pastel-prism");
    expect(root().contains("pastel-prism-mode")).toBe(true);
    expect(JSON.parse(localStorage.getItem(DISPLAY_PREFS_KEY) ?? "{}").theme).toBe("pastel-prism");
    await act(async () => prefs?.setTheme("dark"));
    expect(root().contains("pastel-prism-mode")).toBe(false);
    await app.unmount();
  });

  it("is offered in Settings, in View > Theme and among the toolbar's options", () => {
    const noop = () => {};
    const html = renderToStaticMarkup(
      <SettingsModal
        onClose={noop}
        theme="pastel-prism"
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
    expect(html).toMatch(/id="settings-theme-pastel-prism"[^>]*checked/);
    const item = menuActions().find((i) => i.id === "view.theme.pastelPrism");
    expect(item?.label).toBe("Pastel Prism");
    expect(item?.check).toBe(true);
    expect(toolbarActions("options").map((a) => a.id)).toContain("view.theme.pastelPrism");
  });

  it("takes every High Contrast rule: the edges, the focus ring and the marks that are not colour alone", () => {
    // Each rule of the app's High Contrast theme names Pastel Prism beside it, selector for selector, so Pastel Prism draws an edge on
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
      const prism = parts
        .filter((s) => s.startsWith(":root.pastel-prism-mode"))
        .map((s) => s.replace(":root.pastel-prism-mode", ""));
      expect(prism, sel).toEqual(hc);
    }
  });

  it("changes colours only: its token block holds no rule that hides or replaces a word or an icon", () => {
    const block = indexCss.slice(indexCss.indexOf(":root.pastel-prism-mode {"));
    const body = block.slice(block.indexOf("{") + 1, block.indexOf("\n}")).replace(/\/\*[\s\S]*?\*\//g, "");
    const lines = body
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    expect(lines.length).toBeGreaterThan(80);
    for (const line of lines) expect(line, "a Pastel Prism line that is not a token").toMatch(/^--[\w-]+\s*:[^;]+;$/);
  });

  it("draws the editor from its tokens on a light ground, not One Dark", async () => {
    const ide = (await import("../features/editor/IdePanel.tsx?raw")).default.replace(/\s+/g, " ");
    expect(ide).toMatch(/theme === "pastel-prism" \|\| theme === "nishiki" \? lightTokenEditor/);
    const editor = (await import("../features/editor/highContrastEditor.ts?raw")).default.replace(/\s+/g, " ");
    expect(editor).toMatch(/export const lightTokenEditor: Extension = \[chrome\(false\)/);
  });
});
