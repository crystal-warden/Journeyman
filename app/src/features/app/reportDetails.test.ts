import { describe, expect, it } from "vitest";
import { reportDetails } from "./reportDetails";
import { supportContact } from "../../support";

describe("a problem report's details", () => {
  it("names the version, build, tier, pack and lesson, and nothing of the learner's work", () => {
    const text = reportDetails({
      version: "0.1.0",
      pack: { id: "python", version: "0.9.0-alpha" },
      chapterId: "tut-03-02",
      tier: "floor",
      storeBuild: false,
    });
    expect(text).toContain("Journeyman 0.1.0 (direct download build)");
    expect(text).toContain("Device tier: floor");
    expect(text).toContain("Pack: python 0.9.0-alpha");
    expect(text).toContain("Lesson: tut-03-02");
    expect(text.split("\n")).toHaveLength(5);
  });

  it("adds the device profile when there is one", () => {
    const text = reportDetails({ version: "0.1.0", firstRun: { tier: "mid", device: { ram_gb: 16 } } });
    expect(text).toContain("Device profile:");
    expect(text).toContain('"tier": "mid"');
  });

  it("says where to send it", () => {
    expect(supportContact()).toBe("support@crystalwardenlabs.com");
  });
});
