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
import editorSrcRaw from "../features/editor/highContrastEditor.ts?raw";

// Read with its whitespace folded, so a formatter's line breaks do not change what the test sees.
const ideSrc = ideSrcRaw.replace(/\s+/g, " ");
const editorSrc = editorSrcRaw.replace(/\s+/g, " ");

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.reject(new Error("no backend"))) }));

/** Nishiki: a light Theme choice after the Japanese woodblock prints, sumi ink on washi with Prussian blue, beni red, pine
 *  green and ochre, held to WCAG 2.2 AAA and APCA Gold. */
let prefs: ReturnType<typeof useAppPreferences> | null = null;
function Probe({ onPrefs }: { onPrefs: (p: ReturnType<typeof useAppPreferences>) => void }) {
  const p = useAppPreferences();
  useEffect(() => onPrefs(p));
  return null;
}
const root = () => document.documentElement.classList;

describe("the Nishiki theme", () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    prefs = null;
  });

  it("is a choice that is saved and read back, and never follows the system", () => {
    expect(parseDisplayPrefs(JSON.stringify({ theme: "nishiki" })).theme).toBe("nishiki");
    expect(resolveTheme("nishiki", true)).toBe("nishiki");
    expect(resolveTheme("nishiki", false)).toBe("nishiki");
  });

  it("sets its class on the root, and only its class: it is not the Light theme", () => {
    const nishiki: DisplayPreferences = { ...DEFAULT_DISPLAY_PREFS, theme: "nishiki" };
    applyPreferenceClasses(nishiki, document.documentElement, document.body, false);
    expect(root().contains(ROOT_CLASSES.nishikiTheme)).toBe(true);
    expect(root().contains(ROOT_CLASSES.lightTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.nightshadeTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.basaltTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.highContrastTheme)).toBe(false);
    applyPreferenceClasses({ ...nishiki, theme: "light" }, document.documentElement, document.body, false);
    expect(root().contains(ROOT_CLASSES.nishikiTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.lightTheme)).toBe(true);
    // The class is the one the stylesheet's token block and rules are written against.
    expect(indexCss).toMatch(/^:root\.nishiki-mode \{/m);
    expect(hcCss).toContain(":root.nishiki-mode");
  });

  it("applies live from the preference and is kept across a restart", async () => {
    const app = await mount(
      <Probe
        onPrefs={(p) => {
          prefs = p;
        }}
      />,
    );
    await act(async () => prefs?.setTheme("nishiki"));
    expect(prefs?.resolvedTheme).toBe("nishiki");
    expect(root().contains("nishiki-mode")).toBe(true);
    expect(JSON.parse(localStorage.getItem(DISPLAY_PREFS_KEY) ?? "{}").theme).toBe("nishiki");
    await act(async () => prefs?.setTheme("dark"));
    expect(root().contains("nishiki-mode")).toBe(false);
    await app.unmount();
  });

  it("is offered in Settings, in View > Theme and among the toolbar's options", () => {
    const noop = () => {};
    const html = renderToStaticMarkup(
      <SettingsModal
        onClose={noop}
        theme="nishiki"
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
    expect(html).toMatch(/id="settings-theme-nishiki"[^>]*checked/);
    const item = menuActions().find((i) => i.id === "view.theme.nishiki");
    expect(item?.label).toBe("Nishiki");
    expect(item?.check).toBe(true);
    expect(toolbarActions("options").map((a) => a.id)).toContain("view.theme.nishiki");
  });

  it("takes every High Contrast rule: the edges, the focus ring and the marks that are not colour alone", () => {
    // Each rule of the app's High Contrast theme names Nishiki beside it, selector for selector, so Nishiki draws an edge on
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
      const nishiki = parts
        .filter((s) => s.startsWith(":root.nishiki-mode"))
        .map((s) => s.replace(":root.nishiki-mode", ""));
      expect(nishiki, sel).toEqual(hc);
    }
  });

  it("draws the editor and the terminal light, from its own tokens, rather than a dark box on a washi page", () => {
    const block = indexCss.slice(indexCss.indexOf(":root.nishiki-mode {"));
    const body = block.slice(block.indexOf("{") + 1, block.indexOf("\n}"));
    const token = (name: string) => body.match(new RegExp(`^\\s*${name}\\s*:\\s*([^;]+);`, "m"))?.[1].trim();
    // Washi grounds: every channel high, and the editor and terminal grounds no darker than the page's.
    for (const name of ["--bg-editor", "--bg-terminal"]) {
      const hex = token(name)!;
      expect(hex).toMatch(/^#[e-f][0-9a-f][e-f][0-9a-f][d-f][0-9a-f]$/);
    }
    // The editor takes the token-driven theme in its light form, not One Dark and not the dark-ground variant, and that
    // form tells CodeMirror the ground is light.
    expect(ideSrc).toMatch(/theme === "pastel-prism" \|\| theme === "nishiki" \? lightTokenEditor/);
    expect(editorSrc).toMatch(/export const lightTokenEditor: Extension = \[chrome\(false\)/);
    expect(editorSrc).toMatch(/export const highContrastEditor: Extension = \[chrome\(true\)/);
  });

  it("changes colours only: its token block holds no rule that hides or replaces a word or an icon", () => {
    const block = indexCss.slice(indexCss.indexOf(":root.nishiki-mode {"));
    const body = block.slice(block.indexOf("{") + 1, block.indexOf("\n}")).replace(/\/\*[\s\S]*?\*\//g, "");
    const lines = body
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    expect(lines.length).toBeGreaterThan(80);
    for (const line of lines) expect(line, "a Nishiki line that is not a token").toMatch(/^--[\w-]+\s*:[^;]+;$/);
  });
});
