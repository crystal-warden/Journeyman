// Embedded Local Time-Series Pacing & Adaptive Cycle Engine

import type { Grade, SrsState } from "./srs";
import { schedule, initialSrs } from "./srs";
import { readRecordRaw, writeRecord } from "../records/store";

export interface ReadingSessionEvent {
  timestamp: number;
  chapterId: string;
  activeSeconds: number;
}

export interface QuizAttemptEvent {
  timestamp: number;
  chapterId: string;
  questionId: string;
  grade: Grade;
  responseTimeMs: number;
}

export interface ChapterPacingMetrics {
  chapterId: string;
  totalActiveSeconds: number;
  sessionsCount: number;
  lastConsumedAt: number;
  unlockedBatches: number;
  masteryScore: number; // 0-100%
  cycleDiameterDays: number;
  nextReviewDueAt: number;
}

interface TimeSeriesState {
  readingEvents: ReadingSessionEvent[];
  quizEvents: QuizAttemptEvent[];
  srsRecords: Record<string, SrsState>; // key: `${chapterId}:${questionId}`
}

function loadStore(): TimeSeriesState {
  try {
    const raw = readRecordRaw("time_series_pacing");
    if (raw) return jsonToState(raw);
  } catch (e) {
    console.warn("Failed to load time series store:", e);
  }
  return { readingEvents: [], quizEvents: [], srsRecords: {} };
}

let lastSavedJson: string | null = null;

function saveStore(state: TimeSeriesState) {
  try {
    const raw = JSON.stringify(state);
    if (raw === lastSavedJson) return;
    writeRecord("time_series_pacing", state);
    lastSavedJson = raw;
  } catch (e) {
    console.warn("Failed to save time series store:", e);
  }
}

/** Reading on one chapter with gaps shorter than this is one session. */
export const SESSION_GAP_MS = 30 * 60 * 1000;

/**
 * Merge consecutive same-chapter events less than a session gap apart. Until 2026-10-12 every 5 seconds of an open
 * reader appended an event and rewrote the whole store; one learner's store reached 4.5 MB, and WebKit's
 * local-storage journal grew about 3 GB an hour while the app was open (a weekend filled the disk). Compacting on
 * load shrinks an existing store to one event per session.
 */
export function compactReadingEvents(events: ReadingSessionEvent[]): ReadingSessionEvent[] {
  const out: ReadingSessionEvent[] = [];
  for (const e of events) {
    const last = out[out.length - 1];
    if (last && last.chapterId === e.chapterId && e.timestamp - last.timestamp < SESSION_GAP_MS) {
      last.activeSeconds += e.activeSeconds;
      last.timestamp = e.timestamp;
    } else {
      out.push({ ...e });
    }
  }
  return out;
}

function jsonToState(raw: string): TimeSeriesState {
  const data = JSON.parse(raw);
  return {
    readingEvents: compactReadingEvents(data.readingEvents || []),
    quizEvents: data.quizEvents || [],
    srsRecords: data.srsRecords || {},
  };
}

// Global in-memory state, loaded on first use: the record store is filled before the first render, but
// this module is evaluated before that.
let loaded: TimeSeriesState | null = null;
function state(): TimeSeriesState {
  return (loaded ??= loadStore());
}

/** Drop the in-memory state so the next use reads the stored record: after a progress import merged into
 * it, the import's result is the truth, not what this module last held. */
export function reloadTimeSeries(): void {
  loaded = null;
  lastSavedJson = null;
}

/** Add reading time: it extends the chapter's current session, or starts one after a gap (`timestamp` is the
 * session's latest activity). */
export function logReadingTime(chapterId: string, activeSeconds: number) {
  if (activeSeconds <= 0) return;
  const now = Date.now();
  const last = state().readingEvents[state().readingEvents.length - 1];
  if (last && last.chapterId === chapterId && now - last.timestamp < SESSION_GAP_MS) {
    last.activeSeconds += activeSeconds;
    last.timestamp = now;
  } else {
    state().readingEvents.push({ timestamp: now, chapterId, activeSeconds });
  }
  saveStore(state());
}

export function logQuizAttempt(chapterId: string, questionId: string, grade: Grade, responseTimeMs: number) {
  const now = Date.now();
  state().quizEvents.push({
    timestamp: now,
    chapterId,
    questionId,
    grade,
    responseTimeMs,
  });

  const key = `${chapterId}:${questionId}`;
  const prevSrs = state().srsRecords[key] || initialSrs(now);
  state().srsRecords[key] = schedule(prevSrs, grade, now);

  saveStore(state());
}

function calculateCycleDiameter(chapterId: string): number {
  // The pacing aggregates are scoped to THIS chapter's pack: reading one pack must not change another
  // pack's review cadence. Progress keys are `packId:chapterId` (progressChapterKey), so the pack is
  // the prefix up to the first ':'; an un-prefixed (pre-namespacing) key aggregates with its own kind.
  const sep = chapterId.indexOf(":");
  const packPrefix = sep >= 0 ? chapterId.slice(0, sep + 1) : null;
  const packReadingEvents = state().readingEvents.filter((e) =>
    packPrefix ? e.chapterId.startsWith(packPrefix) : !e.chapterId.includes(":"),
  );

  // Total reading hours across this pack's chapters
  const globalActiveSeconds = packReadingEvents.reduce((acc, e) => acc + e.activeSeconds, 0);
  const globalReadingHours = globalActiveSeconds / 3600;

  // Distinct chapters of this pack interacted with
  const distinctChapters = new Set(packReadingEvents.map((e) => e.chapterId)).size;

  // 1. Expanding Adaptive Cycle Diameter (in Days)
  // D = D_base + (completedChapters * 0.25) + (totalHours * 0.5)
  return 1.0 + distinctChapters * 0.25 + globalReadingHours * 0.5;
}

function calculateUnlockedBatches(totalActiveSeconds: number): number {
  // 2. Batch Release Pacing: 1 batch unlocked every 30 seconds of active reading (min 1 unlocked)
  return Math.max(1, Math.floor(totalActiveSeconds / 30) + 1);
}

function calculateSrsMetrics(chapterId: string, now: number, cycleDiameterDays: number) {
  // 3. Mastery Score & Next Due Date calculation from SRS records
  const chapterSrsKeys = Object.keys(state().srsRecords).filter((k) => k.startsWith(`${chapterId}:`));

  let totalMastery = 0;
  let minDueAt = now + cycleDiameterDays * 86_400_000;

  if (chapterSrsKeys.length === 0) {
    return { masteryScore: 0, nextReviewDueAt: minDueAt };
  }

  chapterSrsKeys.forEach((key) => {
    const srs = state().srsRecords[key];
    // Ease of 2.5+ is 100% mastery, 1.3 is 0%
    const itemMastery = Math.min(100, Math.max(0, ((srs.ease - 1.3) / 1.7) * 100));
    totalMastery += itemMastery;
    if (srs.dueAt < minDueAt) {
      minDueAt = srs.dueAt;
    }
  });

  return {
    masteryScore: Math.round(totalMastery / chapterSrsKeys.length),
    nextReviewDueAt: minDueAt,
  };
}

/**
 * Calculates adaptive pacing metrics for a chapter given total platform activity.
 */
export function getChapterPacing(chapterId: string, now: number = Date.now()): ChapterPacingMetrics {
  const chapterReadingEvents = state().readingEvents.filter((e) => e.chapterId === chapterId);
  const totalActiveSeconds = chapterReadingEvents.reduce((acc, e) => acc + e.activeSeconds, 0);
  const sessionsCount = chapterReadingEvents.length;

  const lastEvent = chapterReadingEvents[chapterReadingEvents.length - 1];
  const lastConsumedAt = lastEvent ? lastEvent.timestamp : now;

  const cycleDiameterDays = calculateCycleDiameter(chapterId);
  const unlockedBatches = calculateUnlockedBatches(totalActiveSeconds);
  const { masteryScore, nextReviewDueAt } = calculateSrsMetrics(chapterId, now, cycleDiameterDays);

  return {
    chapterId,
    totalActiveSeconds,
    sessionsCount,
    lastConsumedAt,
    unlockedBatches,
    masteryScore,
    cycleDiameterDays,
    nextReviewDueAt,
  };
}

/**
 * Forget one pack's reading time, quiz attempts and spaced repetition (`packId:` chapter ids), when the pack is
 * removed with its work. Returns how many entries went.
 */
export function forgetPackPacing(packId: string): number {
  const prefix = `${packId}:`;
  const s = state();
  const before = s.readingEvents.length + s.quizEvents.length + Object.keys(s.srsRecords).length;
  s.readingEvents = s.readingEvents.filter((e) => !e.chapterId.startsWith(prefix));
  s.quizEvents = s.quizEvents.filter((e) => !e.chapterId.startsWith(prefix));
  s.srsRecords = Object.fromEntries(Object.entries(s.srsRecords).filter(([k]) => !k.startsWith(prefix)));
  const gone = before - (s.readingEvents.length + s.quizEvents.length + Object.keys(s.srsRecords).length);
  if (gone > 0) saveStore(s);
  return gone;
}

/**
 * One-time re-keying of progress recorded before it was pack-scoped. Reading events, quiz events, and
 * spaced-repetition records whose chapter id is one of THIS pack's bare chapter ids move to
 * `packId:chapterId`. Safe because a bare id is only re-keyed by the pack that actually contains that
 * chapter (and no two shipped packs share a chapter id); idempotent, since a re-keyed record no longer
 * matches a bare id. Returns how many records moved.
 */
export function migrateProgressToPack(packId: string, chapterIds: readonly string[]): number {
  const bare = new Set(chapterIds);
  let moved = 0;
  for (const e of state().readingEvents) {
    if (bare.has(e.chapterId)) {
      e.chapterId = `${packId}:${e.chapterId}`;
      moved++;
    }
  }
  for (const e of state().quizEvents) {
    if (bare.has(e.chapterId)) {
      e.chapterId = `${packId}:${e.chapterId}`;
      moved++;
    }
  }
  for (const key of Object.keys(state().srsRecords)) {
    const sep = key.indexOf(":");
    if (sep > 0 && bare.has(key.slice(0, sep))) {
      state().srsRecords[`${packId}:${key}`] = state().srsRecords[key];
      delete state().srsRecords[key];
      moved++;
    }
  }
  if (moved > 0) saveStore(state());
  return moved;
}

export function getSrsState(chapterId: string, questionId: string): SrsState | null {
  const key = `${chapterId}:${questionId}`;
  return state().srsRecords[key] || null;
}
