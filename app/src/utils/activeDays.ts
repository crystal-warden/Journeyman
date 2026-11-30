/**
 * A quiet weekly rhythm: on how many of the last seven days the learner practised, from days kept on this device.
 *
 * Local only: plain browser storage, never a record document, so it is not in the practice
 * record, the progress backup or any sync, and it is never compared with anything. There is no streak and no
 * message about a day missed; the Library shows the count when there is one, and nothing otherwise.
 */
const KEY = "journeyman.activeDays.v1";
/** Days older than this are dropped: the rhythm looks back a week. */
const KEEP_DAYS = 31;

/** A calendar day on this device's clock, `YYYY-MM-DD`. */
export function localDay(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function read(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((d): d is string => typeof d === "string") : [];
  } catch {
    return [];
  }
}

/** The days to keep after practising on `now`: today added once, and nothing older than a month. */
export function withDay(days: readonly string[], now: Date): string[] {
  const cutoff = new Date(now);
  cutoff.setDate(cutoff.getDate() - KEEP_DAYS);
  const oldest = localDay(cutoff);
  return [...new Set([...days, localDay(now)])].filter((d) => d > oldest).sort();
}

/** On how many of the seven days ending `now` (today included) the learner practised. */
export function daysInLastWeek(days: readonly string[], now: Date): number {
  const week = new Set<string>();
  for (let i = 0; i < 7; i++) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    week.add(localDay(d));
  }
  return new Set(days.filter((d) => week.has(d))).size;
}

/** Note that the learner practised today (a run, a lesson step, an answer). A convenience: a storage failure forgets. */
export function noteActiveDay(now: Date = new Date()): void {
  try {
    const days = read();
    if (days.includes(localDay(now))) return;
    window.localStorage.setItem(KEY, JSON.stringify(withDay(days, now)));
  } catch {
    /* a convenience only */
  }
}

/** The Library's line, or null before any practice this week. */
export function weeklyRhythm(now: Date = new Date()): string | null {
  const n = typeof window === "undefined" ? 0 : daysInLastWeek(read(), now);
  return n === 0 ? null : `You practised on ${n} of the last 7 days.`;
}
