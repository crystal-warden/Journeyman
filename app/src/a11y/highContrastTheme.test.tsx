// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

/** The app's own High Contrast theme: a fourth Theme choice beside System, Light and Dark. */
let prefs: ReturnType<typeof useAppPreferences> | null = null;
function Probe({ onPrefs }: { onPrefs: (p: ReturnType<typeof useAppPreferences>) => void }) {
  const p = useAppPreferences();
  useEffect(() => onPrefs(p));
  return null;
}
const root = () => document.documentElement.classList;

describe("the High Contrast theme", () => {
  const realMatchMedia = window.matchMedia;
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    prefs = null;
  });
  afterEach(() => {
    window.matchMedia = realMatchMedia;
  });

  it("is a choice that is saved and read back, and never follows the system", () => {
    expect(parseDisplayPrefs(JSON.stringify({ theme: "high-contrast" })).theme).toBe("high-contrast");
    expect(resolveTheme("high-contrast", true)).toBe("high-contrast");
    expect(resolveTheme("high-contrast", false)).toBe("high-contrast");
  });

  it("sets its class on the root, and only its class", () => {
    const hc: DisplayPreferences = { ...DEFAULT_DISPLAY_PREFS, theme: "high-contrast" };
    applyPreferenceClasses(hc, document.documentElement, document.body, false);
    expect(root().contains(ROOT_CLASSES.highContrastTheme)).toBe(true);
    expect(root().contains(ROOT_CLASSES.lightTheme)).toBe(false);
    applyPreferenceClasses({ ...hc, theme: "light" }, document.documentElement, document.body, false);
    expect(root().contains(ROOT_CLASSES.highContrastTheme)).toBe(false);
    expect(root().contains(ROOT_CLASSES.lightTheme)).toBe(true);
    // The class is the one the stylesheet's token block and rules are written against.
    expect(indexCss).toMatch(/^:root\.high-contrast-mode \{/m);
    expect(hcCss).toContain(":root.high-contrast-mode");
  });

  it("applies live from the preference and is kept across a restart", async () => {
    const app = await mount(
      <Probe
        onPrefs={(p) => {
          prefs = p;
        }}
      />,
    );
    await act(async () => prefs?.setTheme("high-contrast"));
    expect(prefs?.resolvedTheme).toBe("high-contrast");
    expect(root().contains("high-contrast-mode")).toBe(true);
    expect(JSON.parse(localStorage.getItem(DISPLAY_PREFS_KEY) ?? "{}").theme).toBe("high-contrast");
    await act(async () => prefs?.setTheme("dark"));
    expect(root().contains("high-contrast-mode")).toBe(false);
    await app.unmount();
  });

  it("is offered in Settings, in View > Theme and among the toolbar's options", () => {
    const noop = () => {};
    const html = renderToStaticMarkup(
      <SettingsModal
        onClose={noop}
        theme="high-contrast"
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
    expect(html).toMatch(/id="settings-theme-high-contrast"[^>]*checked/);
    const item = menuActions().find((i) => i.id === "view.theme.highContrast");
    expect(item?.label).toBe("High Contrast");
    expect(item?.check).toBe(true);
    expect(toolbarActions("options").map((a) => a.id)).toContain("view.theme.highContrast");
  });

  it("gives every control and panel an edge and marks each state by more than colour", () => {
    const rule = (sel: RegExp) => hcCss.replace(/\s+/g, " ").match(sel)?.[0] ?? "";
    // Every control: buttons, fields, tabs and menu items.
    expect(rule(/:root\.high-contrast-mode :is\(button, input, select, textarea[^{]*\{[^}]*\}/)).toContain(
      "border: 1px solid var(--border-color)",
    );
    expect(rule(/:root\.high-contrast-mode \.panel-column,[^{]*\{[^}]*\}/)).toContain(
      "border: 1px solid var(--border-color)",
    );
    // The selected tab is underlined and bold, not only yellow.
    const selected = rule(/:root\.high-contrast-mode \[role="tab"\]\[aria-selected="true"\][^{]*\{[^}]*\}/);
    expect(selected).toContain("text-decoration: underline");
    expect(selected).toContain("font-weight: 700");
    // Links are underlined; a disabled control is dashed rather than dimmed.
    expect(rule(/:root\.high-contrast-mode a,[^{]*\{[^}]*\}/)).toContain("text-decoration: underline");
    const disabled = rule(
      /:root\.high-contrast-mode :is\(button, input, select, textarea, \.btn\):disabled[^{]*\{[^}]*\}/,
    );
    expect(disabled).toContain("opacity: 1");
    expect(disabled).toContain("border-style: dashed");
    // The focus ring is the theme's yellow accent.
    expect(rule(/:root\.high-contrast-mode \*:focus-visible,[^{]*\{[^}]*\}/)).toContain(
      "outline: 3px solid var(--accent-color)",
    );
  });

  it("keeps the system's forced-colours and increased-contrast rules beside it", () => {
    expect(hcCss).toContain("@media (forced-colors: active)");
    expect(hcCss).toContain("@media (prefers-contrast: more)");
    // The theme's own rules sit outside both media blocks, so they apply whatever the system asks.
    const own = hcCss.indexOf(":root.high-contrast-mode .panel-column");
    expect(own).toBeGreaterThan(hcCss.lastIndexOf("@media"));
  });

  it("draws the editor from the theme's tokens instead of One Dark", () => {
    expect(ideSrc).toMatch(
      /theme === "high-contrast" \|\| theme === "basalt" \|\| theme === "aurora" \|\| theme === "nightshade" \|\| theme === "tessera" \? highContrastEditor/,
    );
  });
});
