import { describe, it, expect } from "vitest";
import { describeCheck } from "./packUpdates";

describe("the Library's update sentences", () => {
  const base = { pack: "python", installed: "1.0.0", available: "1.1.0", requires_app: null };
  it("says what a check found", () => {
    expect(describeCheck({ ...base, status: "none" })).toBe("This pack does not offer updates.");
    expect(describeCheck({ ...base, status: "current" })).toBe("You have the newest version.");
    expect(describeCheck({ ...base, status: "available" })).toBe("Version 1.1.0 is available.");
    expect(describeCheck({ ...base, status: "needs-newer-app", requires_app: "2.0.0" })).toBe(
      "Version 1.1.0 needs Journeyman 2.0.0 or newer, so update Journeyman first.",
    );
  });
});
