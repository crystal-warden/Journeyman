import { create } from "zustand";

/**
 * The Browser tab shows only pages the learner's own programs serve on this computer: the desk's server, its docs
 * page, a stand-in. Lessons from Act III on end with "open http://127.0.0.1:7880/... in the Browser tab"; the app
 * had no browser, so seventeen Try-its could not be done. The Browser tab is a pane for
 * 127.0.0.1. The content-security policy's frame-src holds the same line, so a link that leaves the machine is
 * refused by the webview itself, not only by this check.
 */
const LOOPBACK = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?(\/[^\s]*)?$/i;

/** True for an http URL on this computer, the only kind the Browser tab opens. */
/**
 * The address the Browser tab's frame loads for a learner's page. On Windows a learner's server runs inside the
 * execution cage, whose loopback Windows keeps the webview off, so the page comes through the `jmlocal` scheme,
 * which fetches it from inside the cage (src-tauri/src/local_page.rs): `http://127.0.0.1:7871/a` is
 * `http://jmlocal.localhost/7871/a`. Elsewhere the frame loads the address itself.
 */
export function framePageUrl(url: string, windows: boolean = isWindows()): string {
  if (!windows) return url;
  const m = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)(\/.*)?$/.exec(url.trim());
  return m ? `http://jmlocal.localhost/${m[1]}${m[2] ?? "/"}` : url;
}

function isWindows(): boolean {
  return typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent);
}

export function isLocalUrl(text: string): boolean {
  return LOOPBACK.test(text.trim());
}

/**
 * What a learner typed in the address bar, as a URL to open, or null when it is not one this tab opens. A bare
 * `127.0.0.1:7880/x` or `localhost:7880` gets its `http://`; https is refused (the learner's servers speak http).
 */
export function localUrlFrom(typed: string): string | null {
  const text = typed.trim();
  const url = /^[a-z]+:\/\//i.test(text) ? text : `http://${text}`;
  return isLocalUrl(url) ? url : null;
}

interface LocalPageState {
  /** The page the Browser tab shows, or "" before any has been opened. */
  url: string;
  /** Raised on every open, so opening the same page again reloads it and brings the tab forward. */
  opened: number;
  open: (url: string) => void;
}

export const useLocalPage = create<LocalPageState>((set) => ({
  url: "",
  opened: 0,
  open: (url) => {
    if (isLocalUrl(url)) set((s) => ({ url: url.trim(), opened: s.opened + 1 }));
  },
}));
