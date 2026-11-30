import { describe, expect, it } from "vitest";

/**
 * No key object is ever stored by the webview. On macOS, WebKit wraps every WebCrypto key kept in IndexedDB with a
 * "WebCrypto Master Key" in the login keychain, and a build with another code signature can read it only after the
 * keychain password prompt (seen in a demo run). IndexedDB is the only web store that can hold a CryptoKey
 * (localStorage holds strings), so the app's code under src must not use it at all. The witness key is the backend's
 * (witnessKey.ts); a key the app needs to keep belongs there too.
 */
const sources = import.meta.glob(["/src/**/*.ts", "/src/**/*.tsx", "!/src/**/*.test.ts", "!/src/**/*.test.tsx"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

describe("no stored key objects", () => {
  it("finds the sources it is meant to scan", () => {
    const names = Object.keys(sources);
    expect(names.some((n) => n === "/src/ledger/witnessKey.ts")).toBe(true);
    expect(names.some((n) => n === "/src/ledger/countersign.ts")).toBe(true);
    expect(names.some((n) => n.endsWith(".test.ts"))).toBe(false);
  });

  it("no source under src outside the tests uses IndexedDB", () => {
    const offenders = Object.entries(sources)
      .filter(([, text]) => /\bindexedDB\b|\bIDB[A-Z]\w*|\bIDBFactory\b/.test(withoutComments(text)))
      .map(([name]) => name);
    expect(offenders).toEqual([]);
  });
});
