import { describe, it, expect } from "vitest";
import { etaSeconds, formatEta, trimSamples } from "./downloadEta";

describe("the model download's time left", () => {
  it("averages the recent speed", () => {
    // 10 MB/s for 5 s, 950 MB to go: 95 s.
    const samples = [0, 1, 2, 3, 4, 5].map((s) => ({ at: s * 1000, downloaded: s * 10_000_000 }));
    expect(etaSeconds(samples, 1_000_000_000)).toBeCloseTo(95, 5);
  });

  it("says nothing until it has a second of progress", () => {
    expect(etaSeconds([{ at: 0, downloaded: 0 }], 100)).toBeNull();
    expect(
      etaSeconds(
        [
          { at: 0, downloaded: 0 },
          { at: 500, downloaded: 10 },
        ],
        100,
      ),
    ).toBeNull();
    expect(formatEta(null)).toBe("");
  });

  it("keeps only the last ten seconds, so a change of speed shows soon", () => {
    const samples = [0, 5000, 11_000, 12_000].map((at) => ({ at, downloaded: at }));
    expect(trimSamples(samples).map((s) => s.at)).toEqual([5000, 11_000, 12_000]);
  });

  it("reads plainly", () => {
    expect(formatEta(4)).toBe("Less than 10 seconds left");
    expect(formatEta(42)).toBe("About 40 seconds left");
    expect(formatEta(61)).toBe("About 1 minute left");
    expect(formatEta(3 * 60 + 20)).toBe("About 3 minutes left");
    expect(formatEta(2 * 3600 + 5 * 60)).toBe("About 2 h 5 min left");
  });
});
