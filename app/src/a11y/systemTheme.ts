import { useSyncExternalStore } from "react";
import type { ResolvedTheme, Theme } from "../types";

/**
 * The system's light or dark setting, as the web view reports it (`prefers-color-scheme`), read live.
 *
 * The "System" theme follows it: a learner whose system turns dark in the evening gets the same in the app without
 * opening Settings. A web view with no matchMedia (the test environment, unless a test mocks it) reads as dark, the
 * app's look before it had a System choice.
 */
const DARK_QUERY = "(prefers-color-scheme: dark)";

function darkQuery(): MediaQueryList | null {
  try {
    return typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(DARK_QUERY)
      : null;
  } catch {
    return null;
  }
}

/** Whether the system asks for dark now. */
export function systemPrefersDark(): boolean {
  return darkQuery()?.matches ?? true;
}

/** Call `onChange` whenever the system's setting changes. Returns the unsubscribe. */
export function subscribeSystemTheme(onChange: () => void): () => void {
  const q = darkQuery();
  if (!q) return () => {};
  if (typeof q.addEventListener === "function") {
    q.addEventListener("change", onChange);
    return () => q.removeEventListener("change", onChange);
  }
  // Older WebKit has only the deprecated listener form.
  q.addListener?.(onChange);
  return () => q.removeListener?.(onChange);
}

/** The system's dark setting, re-rendering the caller when it changes. */
export function useSystemPrefersDark(): boolean {
  return useSyncExternalStore(subscribeSystemTheme, systemPrefersDark, () => true);
}

/** The palette a theme choice shows: System becomes the system's light or dark; High Contrast, Basalt, Aurora, Nightshade, Tessera, Pastel Prism and Nishiki are
 *  always themselves. */
export function resolveTheme(theme: Theme, systemDark: boolean): ResolvedTheme {
  return theme === "system" ? (systemDark ? "dark" : "light") : theme;
}
