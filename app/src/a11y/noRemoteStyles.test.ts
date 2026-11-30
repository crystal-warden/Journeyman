import { describe, expect, it } from "vitest";

/**
 * The app never fetches anything from the network for its interface. The content security policy
 * (src-tauri/tauri.conf.json) allows fonts and styles from 'self' only, so a stylesheet that imports a
 * remote font (as index.css once did, from fonts.googleapis.com) is blocked and silently does nothing.
 * This scans every stylesheet under src for an absolute http: or https: (or protocol-relative) URL.
 */
const sheets = import.meta.glob("../**/*.css", { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;

describe("stylesheets stay local", () => {
  it("finds the stylesheets it is meant to scan", () => {
    const names = Object.keys(sheets);
    expect(names.some((n) => n.endsWith("/index.css"))).toBe(true);
    expect(names.some((n) => n.endsWith("/fonts.css"))).toBe(true);
  });

  it("no stylesheet under src imports or references an http: or https: URL", () => {
    const offenders: string[] = [];
    for (const [name, text] of Object.entries(sheets)) {
      const stripped = text.replace(/\/\*[\s\S]*?\*\//g, "");
      for (const m of stripped.matchAll(/(?:https?:)?\/\/[A-Za-z0-9.-]+\.[A-Za-z]{2,}[^\s"')]*/g)) {
        if (
          /^https?:/.test(m[0]) ||
          /(?:url\(|@import)\s*["']?\/\//.test(stripped.slice(Math.max(0, m.index! - 12), m.index! + m[0].length))
        )
          offenders.push(`${name}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("every font file a stylesheet names is in public/fonts, beside its OFL.txt", () => {
    const files = new Set(
      Object.keys(import.meta.glob("../../public/fonts/*/*", { query: "?url" })).map((k) =>
        k.replace("../../public", ""),
      ),
    );
    const urls = Object.values(sheets).flatMap((t) =>
      [...t.matchAll(/url\(\s*["']?(\/fonts\/[^"')]+)["']?\s*\)/g)].map((m) => m[1]),
    );
    expect(urls.length).toBeGreaterThan(10);
    for (const u of urls) {
      expect(files.has(u), u).toBe(true);
      expect(files.has(u.replace(/[^/]+$/, "OFL.txt")), `${u} has its OFL.txt beside it`).toBe(true);
    }
  });
});
