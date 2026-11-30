import { describe, it, expect } from "vitest";
import { EVASION_MARKERS, KNOWN_LANGUAGE_TAGS, REDEEMER_MARKERS } from "./scopeMarkers";

describe("scope marker registries", () => {
  it("keeps every phrase lowercase, trimmed and unique so substring matching on a lowercased question works", () => {
    for (const list of [EVASION_MARKERS, REDEEMER_MARKERS]) {
      for (const m of list) {
        expect(m).toBe(m.toLowerCase().trim());
        expect(m.length).toBeGreaterThan(2);
      }
      expect(new Set(list).size).toBe(list.length);
    }
  });

  it("does not let a phrase sit in both the evasion and the redeemer list", () => {
    const redeemers = new Set(REDEEMER_MARKERS);
    expect(EVASION_MARKERS.filter((m) => redeemers.has(m))).toEqual([]);
  });

  it("recognises rust and python as languages so either pack can flag the other", () => {
    for (const t of ["rust", "rs", "python", "py", "javascript", "go"]) {
      expect(KNOWN_LANGUAGE_TAGS.has(t)).toBe(true);
    }
  });

  it("leaves auxiliary formats out so they are never flagged as a wrong-language solution", () => {
    for (const t of ["toml", "json", "bash", "text", "diff", "yaml", "sh", ""]) {
      expect(KNOWN_LANGUAGE_TAGS.has(t)).toBe(false);
    }
  });

  it("keeps the tag registry lowercase", () => {
    for (const t of KNOWN_LANGUAGE_TAGS) expect(t).toBe(t.toLowerCase());
  });
});
