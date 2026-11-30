import { describe, it, expect } from "vitest";
import { stepAfterArchive, stepAfterToolchain } from "./installSteps";

describe("the steps after a pack's archive installs", () => {
  it("downloads a toolchain for a Rust pack only, and never in the store build", () => {
    expect(stepAfterArchive("rust", true, false)).toBe("toolchain");
    expect(stepAfterArchive("rust", true, true)).toBe("done");
    expect(stepAfterArchive("python", false, false)).toBe("done");
    expect(stepAfterArchive(undefined, false, false)).toBe("done");
  });

  it("asks for a license key only for a pack sold separately, outside the store build", () => {
    expect(stepAfterArchive("python", true, false)).toBe("activation");
    expect(stepAfterToolchain(true, false)).toBe("activation");
    expect(stepAfterToolchain(false, false)).toBe("done");
    expect(stepAfterToolchain(true, true)).toBe("done");
  });
});
