import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_DISPLAY_PREFS,
  DISPLAY_PREFS_KEY,
  parseDisplayPrefs,
  readDisplayPrefs,
  subscribeDisplayPrefs,
  writeDisplayPrefs,
  type StorageChange,
} from "./displayPrefs";

function memoryStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
}

/** Stands in for `window`: two windows of the app share one storage and see each other's writes as events. */
function eventSource() {
  const listeners = new Set<(e: StorageChange) => void>();
  return {
    addEventListener: (_: "storage", l: (e: StorageChange) => void) => void listeners.add(l),
    removeEventListener: (_: "storage", l: (e: StorageChange) => void) => void listeners.delete(l),
    fire: (e: StorageChange) => listeners.forEach((l) => l(e)),
    count: () => listeners.size,
  };
}

describe("display preferences", () => {
  it("survive a restart: what is written is what the next launch reads", () => {
    const storage = memoryStorage();
    expect(readDisplayPrefs(storage)).toEqual(DEFAULT_DISPLAY_PREFS);
    const prefs = {
      theme: "light",
      fontSize: "large",
      readingFont: "lexend",
      codeFont: "atkinson-mono",
      textWeight: "medium",
      reducedMotion: true,
    } as const;
    writeDisplayPrefs(prefs, storage);
    expect(readDisplayPrefs(storage)).toEqual(prefs);
  });

  it("fall back field by field when the stored value is old, damaged or foreign", () => {
    expect(parseDisplayPrefs("not json")).toEqual(DEFAULT_DISPLAY_PREFS);
    expect(parseDisplayPrefs("null")).toEqual(DEFAULT_DISPLAY_PREFS);
    expect(parseDisplayPrefs(JSON.stringify({ theme: "sepia", fontSize: "large", dyslexiaFont: "yes" }))).toEqual({
      ...DEFAULT_DISPLAY_PREFS,
      fontSize: "large",
    });
  });

  it("keep each bundled code font and fall back to JetBrains Mono for an unknown one", () => {
    for (const f of ["ibm-plex-mono", "cascadia-mono", "source-code-pro"]) {
      expect(parseDisplayPrefs(JSON.stringify({ codeFont: f })).codeFont).toBe(f);
    }
    expect(parseDisplayPrefs(JSON.stringify({ codeFont: "comic-mono" })).codeFont).toBe("jetbrains-mono");
  });

  it("turn an older stored dyslexiaFont into a reading font", () => {
    expect(parseDisplayPrefs(JSON.stringify({ dyslexiaFont: true })).readingFont).toBe("opendyslexic");
    expect(parseDisplayPrefs(JSON.stringify({ dyslexiaFont: false })).readingFont).toBe("inter");
    // A reading font chosen in this version wins over the old flag; an unknown one falls back.
    expect(parseDisplayPrefs(JSON.stringify({ dyslexiaFont: true, readingFont: "lexend" })).readingFont).toBe("lexend");
    expect(parseDisplayPrefs(JSON.stringify({ readingFont: "comic", codeFont: "fira" }))).toEqual(
      DEFAULT_DISPLAY_PREFS,
    );
    // And the old key is not written back.
    const storage = memoryStorage();
    writeDisplayPrefs(parseDisplayPrefs(JSON.stringify({ dyslexiaFont: true })), storage);
    expect(storage.getItem(DISPLAY_PREFS_KEY)).not.toContain("dyslexiaFont");
  });

  it("reach another window the moment they change there", () => {
    const source = eventSource();
    const onChange = vi.fn();
    const stop = subscribeDisplayPrefs(onChange, source);
    const next = { ...DEFAULT_DISPLAY_PREFS, theme: "light" as const };
    source.fire({ key: DISPLAY_PREFS_KEY, newValue: JSON.stringify(next) });
    expect(onChange).toHaveBeenLastCalledWith(next);

    // Another key (story mode, the last pack) is not a display change.
    source.fire({ key: "journeyman.lastPack", newValue: "rust-book" });
    expect(onChange).toHaveBeenCalledTimes(1);

    // Delete My Data clears the whole store: the other window returns to the defaults.
    source.fire({ key: null });
    expect(onChange).toHaveBeenLastCalledWith(DEFAULT_DISPLAY_PREFS);

    stop();
    expect(source.count()).toBe(0);
  });
});
