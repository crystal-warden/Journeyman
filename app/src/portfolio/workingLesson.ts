/**
 * The lesson whose files the workspace holds: the learner's place in the course, not the page on screen.
 *
 * Reading ahead, or back, must not change the workspace. So a lesson's gate and starter
 * files are written for the working lesson only: the first teachable lesson, at or after the learner's anchor,
 * that is not complete. Completing it moves the working lesson on, and the next lesson's tests arrive then.
 * The anchor is the course's first lesson until the learner adopts a checkpoint, which moves it to the next
 * act's first lesson; it is kept per pack in the `working_lesson` record.
 *
 * A lesson's files arrive only once the learner has also reached its page in the reading.
 * Completing a lesson used to bring the next one's tests at once, so a learner still reading, or back on an
 * earlier page, found tests for work they had not met. The furthest page reached is kept per pack in the
 * `reading_reach` record; reading ahead past a lesson counts as reaching it, reading back never undoes it.
 */
import { readRecord, writeRecord } from "../records/store";

type Anchors = Record<string, string>;

function readAnchors(): Anchors {
  const raw = readRecord("working_lesson");
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Anchors) : {};
}

export function workingAnchor(packId: string): string | null {
  const anchor = readAnchors()[packId];
  return typeof anchor === "string" ? anchor : null;
}

export function setWorkingAnchor(packId: string, lessonId: string): void {
  writeRecord("working_lesson", { ...readAnchors(), [packId]: lessonId });
}

/**
 * The first teachable lesson, in course order from the anchor (or the start, when the anchor is unknown),
 * that is not complete. Undefined when every one is.
 */
export function workingLesson(
  order: readonly string[],
  teachable: ReadonlySet<string>,
  completed: ReadonlySet<string>,
  anchor: string | null,
): string | undefined {
  const from = anchor ? Math.max(0, order.indexOf(anchor)) : 0;
  return order.slice(from).find((id) => teachable.has(id) && !completed.has(id));
}

type Reach = Record<string, string>;

function readReach(): Reach {
  const raw = readRecord("reading_reach");
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Reach) : {};
}

/** The furthest page the learner has opened in a pack, or null before any. */
export function readingReach(packId: string): string | null {
  const reached = readReach()[packId];
  return typeof reached === "string" ? reached : null;
}

/** Forget one pack's working lesson and furthest page, when the pack is removed with its work. */
export function forgetPackPlaces(packId: string): void {
  const without = (all: Record<string, string>) =>
    Object.fromEntries(Object.entries(all).filter(([id]) => id !== packId));
  const anchors = readAnchors();
  if (packId in anchors) writeRecord("working_lesson", without(anchors));
  const reach = readReach();
  if (packId in reach) writeRecord("reading_reach", without(reach));
}

/** The later of two pages in course order (either may be missing). */
export function furthestPage(
  order: readonly string[],
  a: string | null | undefined,
  b: string | null | undefined,
): string | null {
  const ia = a ? order.indexOf(a) : -1;
  const ib = b ? order.indexOf(b) : -1;
  if (ia < 0 && ib < 0) return null;
  return ia >= ib ? (a as string) : (b as string);
}

/** Record that the learner opened `chapterId`, when it lies past the furthest page reached so far. */
export function noteReading(packId: string, chapterId: string, order: readonly string[]): boolean {
  const at = order.indexOf(chapterId);
  if (at < 0) return false;
  const current = readingReach(packId);
  if (current !== null && order.indexOf(current) >= at) return false;
  writeRecord("reading_reach", { ...readReach(), [packId]: chapterId });
  return true;
}

/**
 * The lesson whose files the workspace holds: the working lesson once its page has been reached, and until then
 * the last teachable lesson before it, whose files are already in place (its tests pass, and the later lesson's
 * tests are retired with them). Undefined when there is no working lesson and nothing before it.
 */
export function deliveredLesson(
  order: readonly string[],
  teachable: ReadonlySet<string>,
  working: string | undefined,
  reached: string | null,
): string | undefined {
  if (!working) return undefined;
  const at = order.indexOf(working);
  if (at < 0 || (reached !== null && order.indexOf(reached) >= at)) return working;
  for (let i = at - 1; i >= 0; i--) if (teachable.has(order[i])) return order[i];
  return undefined;
}

/**
 * Whether this opening has a place to resume: the learner has been somewhere before, past the course's first page or
 * with a lesson finished. Read once as the pack opens, before this opening records anything.
 */
export function hadPlace(reach: string | null, firstChapterId: string | undefined, completed: number): boolean {
  return reach !== null && (reach !== firstChapterId || completed > 0);
}

/**
 * The lesson the lesson panel shows, given the one it shows now: the working lesson, which only satisfied gates move
 *. A lesson just completed stays on show, with its closing, until the learner chooses Next; a
 * shown lesson that is not complete (a pack update, an adopted checkpoint) gives way to the working one at once.
 */
export function displayedLesson(
  shown: string | null,
  working: string | null,
  completed: ReadonlySet<string>,
): string | null {
  if (shown && working && shown !== working && completed.has(shown)) return shown;
  return working;
}
