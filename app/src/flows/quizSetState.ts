/**
 * Which chapters' quiz sets the learner has fully answered — persisted STATE, not a one-shot event.
 *
 * `quiz_set_complete` used to exist only as the moment the last question was graded. The quiz is
 * visible for the whole chapter, so a learner who finished it before reaching the lesson step that
 * waits on it spent the event early, and on a model-less device the lesson could then never complete.
 * Recording completion lets the app re-deliver `quiz_set_complete` whenever a step that awaits it
 * becomes current (see App.tsx), so the gate reads "has the set been completed", not "was it completed
 * just now".
 *
 * Ids are pack-qualified (`packQualifiedChapterId`) so two packs that share a chapter id never satisfy
 * each other's gates. Stored as a JSON array in the `quiz_set_complete` record: the progress bundle merges it by
 * union across devices (ledger/bundle.ts), and Delete My Data clears it with the rest of the record store.
 * Storage failures are swallowed — the lesson still works, the learner just re-answers the set.
 */

import { RECORD_KEYS, readRecord, writeRecord } from "../records/store";

/** The key the set was stored under before the record store; the bundle's telemetry still names it. */
export const QUIZ_SET_COMPLETE_KEY = RECORD_KEYS.quiz_set_complete;

function read(): string[] {
  const parsed = readRecord("quiz_set_complete");
  return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
}

/** Record that every question in this chapter's quiz set has been answered. Idempotent. */
export function markQuizSetComplete(qualifiedChapterId: string): void {
  try {
    const all = read();
    if (all.includes(qualifiedChapterId)) return;
    writeRecord("quiz_set_complete", [...all, qualifiedChapterId]);
  } catch {
    // fail to floor
  }
}

/** Forget this chapter's completed set, so restarting the lesson asks the questions again. */
export function clearQuizSetComplete(qualifiedChapterId: string): void {
  try {
    writeRecord(
      "quiz_set_complete",
      read().filter((id) => id !== qualifiedChapterId),
    );
  } catch {
    // fail to floor
  }
}

/** True once this chapter's quiz set has been completed on this device (or an imported one). */
export function isQuizSetComplete(qualifiedChapterId: string): boolean {
  return read().includes(qualifiedChapterId);
}

/** Forget every completed set of one pack (`packId:` and `packId@version:` ids), when the pack is removed with its work. */
export function clearPackQuizSets(packId: string): void {
  try {
    const all = read();
    const kept = all.filter((id) => !id.startsWith(`${packId}:`) && !id.startsWith(`${packId}@`));
    if (kept.length !== all.length) writeRecord("quiz_set_complete", kept);
  } catch {
    // fail to floor
  }
}
