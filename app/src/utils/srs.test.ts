import { describe, it, expect } from "vitest";
import { initialSrs, schedule } from "./srs";

const DAY = 86_400_000;
const NOW = 1_700_000_000_000;

describe("spaced repetition scheduling", () => {
  it("starts a new card due immediately with the default ease", () => {
    expect(initialSrs(NOW)).toEqual({ ease: 2.5, intervalDays: 0, reps: 0, lapses: 0, dueAt: NOW });
  });

  it("walks the good ladder 1 day, 6 days, then multiplies by ease", () => {
    const a = schedule(initialSrs(NOW), "good", NOW);
    expect(a.intervalDays).toBe(1);
    expect(a.dueAt).toBe(NOW + DAY);
    const b = schedule(a, "good", NOW);
    expect(b.intervalDays).toBe(6);
    const c = schedule(b, "good", NOW);
    expect(c.intervalDays).toBe(15); // 6 * 2.5
    expect(c.reps).toBe(3);
  });

  it("again resets reps, counts a lapse, lowers ease and makes the card due now", () => {
    const learned = schedule(schedule(initialSrs(NOW), "good", NOW), "good", NOW);
    const lapsed = schedule(learned, "again", NOW);
    expect(lapsed.reps).toBe(0);
    expect(lapsed.lapses).toBe(1);
    expect(lapsed.intervalDays).toBe(0);
    expect(lapsed.dueAt).toBe(NOW);
    expect(lapsed.ease).toBeCloseTo(2.3, 10);
  });

  it("never lets ease fall below 1.3 or rise above 3.0", () => {
    let s = initialSrs(NOW);
    for (let i = 0; i < 20; i++) s = schedule(s, "again", NOW);
    expect(s.ease).toBe(1.3);
    for (let i = 0; i < 20; i++) s = schedule(s, "easy", NOW);
    expect(s.ease).toBe(3.0);
  });

  it("hard never schedules less than one day and easy starts at two", () => {
    expect(schedule(initialSrs(NOW), "hard", NOW).intervalDays).toBe(1);
    expect(schedule(initialSrs(NOW), "easy", NOW).intervalDays).toBe(2);
  });

  it("does not mutate the previous state", () => {
    const prev = initialSrs(NOW);
    const copy = { ...prev };
    schedule(prev, "good", NOW);
    expect(prev).toEqual(copy);
  });
});
