// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, useEffect } from "react";
import { mount } from "./axeRender";
import { resolveTheme } from "./systemTheme";
import { useAppPreferences } from "../features/app/useAppPreferences";
import { DEFAULT_DISPLAY_PREFS, DISPLAY_PREFS_KEY, parseDisplayPrefs } from "../features/app/displayPrefs";
import { SettingsModal } from "../features/app/SettingsModal";
import { renderToStaticMarkup } from "react-dom/server";
import { menuActions } from "../menu/menuTable";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.reject(new Error("no backend"))) }));

/** A stand-in for the system's light or dark setting that a test can flip, as the learner flips it in the system. */
function mockSystemTheme(dark: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    get matches() {
      return dark;
    },
    media: "(prefers-color-scheme: dark)",
    addEventListener: (_: string, l: () => void) => void listeners.add(l),
    removeEventListener: (_: string, l: () => void) => void listeners.delete(l),
  };
  window.matchMedia = vi.fn(() => query as unknown as MediaQueryList);
  return {
    set(next: boolean) {
      dark = next;
      listeners.forEach((l) => l());
    },
    listeners: () => listeners.size,
  };
}

let prefs: ReturnType<typeof useAppPreferences> | null = null;
function Probe({ onPrefs }: { onPrefs: (p: ReturnType<typeof useAppPreferences>) => void }) {
  const p = useAppPreferences();
  useEffect(() => onPrefs(p));
  return null;
}
const lightOn = () => document.documentElement.classList.contains("light-mode");

describe("the System theme", () => {
  const realMatchMedia = window.matchMedia;
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
    prefs = null;
  });
  afterEach(() => {
    window.matchMedia = realMatchMedia;
  });

  it("is the default for a new profile, and a saved Light or Dark choice is kept", () => {
    expect(DEFAULT_DISPLAY_PREFS.theme).toBe("system");
    expect(parseDisplayPrefs(null).theme).toBe("system");
    expect(parseDisplayPrefs(JSON.stringify({ theme: "dark" })).theme).toBe("dark");
    expect(parseDisplayPrefs(JSON.stringify({ theme: "light" })).theme).toBe("light");
    expect(parseDisplayPrefs(JSON.stringify({ theme: "system" })).theme).toBe("system");
  });

  it("resolves to the system's setting, and Light and Dark ignore it", () => {
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
  });

  it("follows the system live in a new profile", async () => {
    const system = mockSystemTheme(false);
    const app = await mount(
      <Probe
        onPrefs={(p) => {
          prefs = p;
        }}
      />,
    );
    expect(prefs?.theme).toBe("system");
    expect(prefs?.resolvedTheme).toBe("light");
    expect(lightOn()).toBe(true);
    await act(async () => system.set(true));
    expect(prefs?.resolvedTheme).toBe("dark");
    expect(lightOn()).toBe(false);
    await act(async () => system.set(false));
    expect(lightOn()).toBe(true);
    await app.unmount();
    expect(system.listeners()).toBe(0);
  });

  it("keeps a saved Dark choice whatever the system says", async () => {
    localStorage.setItem(DISPLAY_PREFS_KEY, JSON.stringify({ theme: "dark" }));
    const system = mockSystemTheme(false);
    const app = await mount(
      <Probe
        onPrefs={(p) => {
          prefs = p;
        }}
      />,
    );
    expect(prefs?.theme).toBe("dark");
    expect(lightOn()).toBe(false);
    await act(async () => system.set(true));
    await act(async () => system.set(false));
    expect(lightOn()).toBe(false);
    // Choosing System from there follows the system at once.
    await act(async () => prefs?.setTheme("system"));
    expect(lightOn()).toBe(true);
    expect(JSON.parse(localStorage.getItem(DISPLAY_PREFS_KEY) ?? "{}").theme).toBe("system");
    await app.unmount();
  });

  it("is offered in Settings and in View > Theme beside Light and Dark", () => {
    const noop = () => {};
    const html = renderToStaticMarkup(
      <SettingsModal
        onClose={noop}
        theme="system"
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
    expect(html).toMatch(/id="settings-theme-system"[^>]*checked/);
    expect(html).toContain('id="settings-theme-light"');
    expect(html).toContain('id="settings-theme-dark"');
    const themeItems = menuActions()
      .filter((i) => i.id.startsWith("view.theme."))
      .map((i) => i.label);
    expect(themeItems).toEqual([
      "System",
      "Light",
      "Dark",
      "High Contrast",
      "Basalt",
      "Aurora",
      "Nightshade",
      "Pastel Prism",
      "Tessera",
      "Nishiki",
    ]);
  });
});
