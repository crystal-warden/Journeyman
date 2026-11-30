import { describe, it, expect } from "vitest";
import cases from "./pack_version_cases.json";
import { appSatisfies, compareVersions, isNewerVersion, tooOldMessage } from "./packVersion";

/** The same cases as `pack/version.rs` reads from `pack_version_cases.json`, so the loader and the installer agree. */
describe("the shared pack version cases", () => {
  it("order every pair the way the installer does", () => {
    for (const c of cases.compare) {
      const got = compareVersions(c.a, c.b);
      expect(got === null ? null : Math.sign(got), `${JSON.stringify(c.a)} against ${JSON.stringify(c.b)}`).toBe(
        c.order,
      );
    }
  });

  it("judge requires_app the way the installer does", () => {
    for (const c of cases.requires_app) {
      expect(appSatisfies(c.requires ?? undefined, c.app), `${JSON.stringify(c.requires)} with app ${c.app}`).toBe(
        c.ok,
      );
    }
  });
});

describe("pack versions", () => {
  it("orders semver with pre-releases", () => {
    expect(isNewerVersion("1.0.0", "0.9.0")).toBe(true);
    expect(isNewerVersion("1.0.0", "1.0.0-alpha")).toBe(true);
    expect(isNewerVersion("1.0.0-beta", "1.0.0-alpha")).toBe(true);
    expect(isNewerVersion("1.0.0-alpha.2", "1.0.0-alpha.1")).toBe(true);
    expect(isNewerVersion("1.0.0-alpha.1", "1.0.0-alpha")).toBe(true);
    expect(isNewerVersion("1.0.0-alpha.10", "1.0.0-alpha.9")).toBe(true);
    expect(isNewerVersion("1.0.0", "1.0.0")).toBe(false);
    expect(isNewerVersion("0.9.0", "1.0.0")).toBe(false);
  });

  it("orders later builds of one release by their date", () => {
    expect(isNewerVersion("0.9.0-alpha+20261017.c7171ba", "0.9.0-alpha+20261016.71e8fb7")).toBe(true);
    expect(isNewerVersion("0.9.0-alpha+20261016.71e8fb7", "0.9.0-alpha+20261017.c7171ba")).toBe(false);
    expect(isNewerVersion("0.9.0-alpha+20261017.c7171ba", "0.9.0-alpha")).toBe(true);
    // Release stamps carry the UTC minute (build_pack.py --stamp-only); the same rule as pack/version.rs.
    expect(isNewerVersion("0.9.0-alpha+202611081530.9c9222b", "0.9.0-alpha+202611080910.a8bc02a")).toBe(true);
    expect(isNewerVersion("0.9.0-alpha+202611080910.a8bc02a", "0.9.0-alpha+20261029.6dbd852")).toBe(true);
    expect(isNewerVersion("0.9.0-alpha+20261029.6dbd852", "0.9.0-alpha+202611080910.a8bc02a")).toBe(false);
    expect(isNewerVersion("0.9.1-alpha+20250101.aaaaaaa", "0.9.0-alpha+20261017.c7171ba")).toBe(true);
  });

  it("never calls a malformed version newer", () => {
    expect(isNewerVersion("banana", "0.9.0")).toBe(false);
    expect(isNewerVersion("0.9.0", "banana")).toBe(false);
    expect(isNewerVersion(undefined, "0.9.0")).toBe(false);
    expect(compareVersions("", "1.0.0")).toBeNull();
  });

  it("treats requires_app as a minimum that fails closed", () => {
    expect(appSatisfies(undefined, "0.1.0")).toBe(true);
    expect(appSatisfies("", "0.1.0")).toBe(true);
    expect(appSatisfies("0.1.0", "0.1.0")).toBe(true);
    expect(appSatisfies("0.1", "0.1.3")).toBe(true);
    expect(appSatisfies("1.2.0", "1.1.9")).toBe(false);
    expect(appSatisfies("soon", "9.9.9")).toBe(false);
    expect(tooOldMessage("Python", "1.2.0", "1.1.9")).toContain("needs Journeyman 1.2.0 or newer");
  });
});
