import { describe, expect, it } from "vitest";
import { daysInLastWeek, localDay, withDay } from "./activeDays";
import bundleSrc from "../ledger/bundle.ts?raw";
import recordsSrc from "../records/store.ts?raw";

describe("the weekly rhythm", () => {
  const now = new Date(2026, 9, 25, 9, 30); // 25 October 2026, local time

  it("counts distinct days in the seven ending today", () => {
    const days = ["2026-10-19", "2026-10-20", "2026-10-23", "2026-10-25", "2026-10-18"];
    expect(daysInLastWeek(days, now)).toBe(4); // the 18th is eight days back
    expect(daysInLastWeek([], now)).toBe(0);
  });

  it("adds today once and forgets days older than a month", () => {
    expect(localDay(now)).toBe("2026-10-25");
    expect(withDay(["2026-09-01", "2026-10-24"], now)).toEqual(["2026-10-24", "2026-10-25"]);
    expect(withDay(["2026-10-25"], now)).toEqual(["2026-10-25"]);
  });

  it("stays on this device: not a record document, not in the progress backup", () => {
    expect(recordsSrc).not.toContain("activeDays");
    expect(bundleSrc).not.toContain("activeDays");
  });
});
