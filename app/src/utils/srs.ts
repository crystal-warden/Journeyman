// SM-2-lite spaced repetition algorithm ported from Crystal Warden Prep.
// Pure scheduling math — no storage dependencies, fully deterministic.

export type Grade = "again" | "hard" | "good" | "easy";

export interface SrsState {
  ease: number; // difficulty multiplier, clamped [1.3, 3.0]
  intervalDays: number; // current interval
  reps: number; // consecutive successful reviews
  lapses: number; // times graded "again"
  dueAt: number; // epoch ms when next due
}

const DAY_MS = 86_400_000;
const EASE_MIN = 1.3;
const EASE_MAX = 3.0;

function clampEase(e: number): number {
  return Math.min(EASE_MAX, Math.max(EASE_MIN, e));
}

export function initialSrs(now: number = Date.now()): SrsState {
  return { ease: 2.5, intervalDays: 0, reps: 0, lapses: 0, dueAt: now };
}

export function schedule(prev: SrsState, grade: Grade, now: number = Date.now()): SrsState {
  let { ease, intervalDays, reps, lapses } = prev;

  switch (grade) {
    case "again":
      reps = 0;
      lapses += 1;
      ease = clampEase(ease - 0.2);
      intervalDays = 0;
      break;
    case "hard":
      ease = clampEase(ease - 0.15);
      intervalDays = Math.max(1, Math.round(intervalDays * 1.2));
      reps += 1;
      break;
    case "good":
      if (reps === 0) intervalDays = 1;
      else if (reps === 1) intervalDays = 6;
      else intervalDays = Math.round(intervalDays * ease);
      reps += 1;
      break;
    case "easy":
      ease = clampEase(ease + 0.15);
      if (reps === 0) intervalDays = 2;
      else if (reps === 1) intervalDays = 8;
      else intervalDays = Math.round(intervalDays * ease * 1.3);
      reps += 1;
      break;
  }

  const dueAt = now + intervalDays * DAY_MS;
  return { ease, intervalDays, reps, lapses, dueAt };
}
