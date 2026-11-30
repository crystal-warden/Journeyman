import { describe, it, expect } from "vitest";
import { join } from "node:path";
import { bundleDir, wantsAppImage } from "./appimage-notices.mjs";

// scripts/appimage-notices.mjs: which builds make an AppImage, and where it lands.

describe("the AppImage notices pass", () => {
  it("runs for a build that makes an AppImage, and only then", () => {
    expect(wantsAppImage([])).toBe(true);
    expect(wantsAppImage(["--bundles", "appimage,deb"])).toBe(true);
    expect(wantsAppImage(["--bundles=deb,appimage"])).toBe(true);
    expect(wantsAppImage(["--bundles", "deb"])).toBe(false);
    expect(wantsAppImage(["--no-bundle"])).toBe(false);
  });

  it("finds the bundle folder for the target and profile", () => {
    expect(bundleDir([], "/app")).toBe(join("/app", "src-tauri", "target", "release", "bundle"));
    expect(bundleDir(["--target", "x", "--debug"], "/app")).toBe(
      join("/app", "src-tauri", "target", "x", "debug", "bundle"),
    );
  });
});
