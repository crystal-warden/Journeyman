import { describe, it, expect } from "vitest";
import { parseToolVersion, compareVersions, versionAdequacy, versionWarning } from "./toolchainVersion";

describe("parseToolVersion", () => {
  it("extracts the version from a cargo --version line", () => {
    expect(parseToolVersion("cargo 1.96.0 (30a34c682 2026-05-25)")).toBe("1.96.0");
  });
  it("extracts from a rustc line too", () => {
    expect(parseToolVersion("rustc 1.97.0 (c980f4866 2026-06-30)")).toBe("1.97.0");
  });
  it("returns null on an unparseable line", () => {
    expect(parseToolVersion("cargo (unknown)")).toBeNull();
  });
});

describe("compareVersions", () => {
  it("orders by major, minor, then patch", () => {
    expect(compareVersions("1.96.0", "1.97.0")).toBe(-1);
    expect(compareVersions("1.97.0", "1.85.0")).toBe(1);
    expect(compareVersions("1.85.0", "1.85.0")).toBe(0);
    expect(compareVersions("2.0.0", "1.99.99")).toBe(1);
  });
});

describe("versionAdequacy", () => {
  it("warns when the resolved toolchain is below the floor", () => {
    const a = versionAdequacy("cargo 1.84.0 (…)", "1.85.0");
    expect(a).toEqual({ adequate: false, resolved: "1.84.0", min: "1.85.0" });
  });
  it("is silent when the resolved toolchain meets or exceeds the floor", () => {
    expect(versionAdequacy("cargo 1.96.0 (…)", "1.85.0").adequate).toBe(true);
    expect(versionAdequacy("cargo 1.85.0 (…)", "1.85.0").adequate).toBe(true);
  });
  it("does not cry wolf on an unparseable or absent version", () => {
    expect(versionAdequacy("weird output", "1.85.0").adequate).toBe(true);
    expect(versionAdequacy(null, "1.85.0").adequate).toBe(true);
  });
});

describe("versionWarning", () => {
  it("names the resolved and required versions and the install source", () => {
    const a = versionAdequacy("cargo 1.84.0", "1.85.0");
    const msg = versionWarning(a, { binary: "cargo", sourceUrl: "https://example.test" });
    expect(msg).toContain("1.84.0");
    expect(msg).toContain("1.85.0");
    expect(msg).toContain("https://example.test");
  });
  it("is pack-neutral: the Python pack's notice mentions no Rust edition", () => {
    const a = versionAdequacy("Python 3.9.6", "3.14.0");
    const msg = versionWarning(a, { binary: "python3" });
    expect(msg).toContain("python3 is 3.9.6");
    expect(msg).toContain("3.14.0");
    expect(msg).not.toMatch(/edition|2024|cargo|rust/i);
  });
});
