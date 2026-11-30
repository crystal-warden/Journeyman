/**
 * The learner's record documents (progress, telemetry, trails, anchors, snapshots).
 *
 * WHERE THEY LIVE
 * ---------------
 * In the app, the backend owns them (src-tauri/src/records): one JSON file per record kind under
 * app data, written atomically and bounded in size. The webview holds a read cache, filled once by
 * `initRecords` before the first render. They used to live in localStorage, where any page script
 * can rewrite them, the browser may evict them, and a store that grew without bound once filled a
 * disk. localStorage still holds them where there is no backend (the browser preview and the
 * tests), under the same keys as before, which is also where the first launch after the move finds
 * what to adopt.
 *
 * Preferences (theme, story mode, last pack, welcome note, editor draft) are not records and stay
 * in localStorage: they are per-viewer conveniences, losing one costs a click, and nothing reads
 * them as evidence of the learner's work.
 */

import { invoke } from "@tauri-apps/api/core";

/** Record kind -> the localStorage key the store used before the move (its adoption source). */
export const RECORD_KEYS = {
  flow_progress: "journeyman.flowProgress.v1",
  quiz_set_complete: "journeyman.quizSetComplete.v1",
  time_series_pacing: "journeyman_time_series_v1",
  workspace_snapshots: "journeyman.snapshots.v1",
  anchors: "journeyman.ledger.anchors.v1",
  scope_telemetry: "journeyman.scopeSignals.v1",
  coverage_telemetry: "journeyman.coverage.v1",
  guard_trail: "journeyman.guardtrail.v1",
  countersignatures: "journeyman.ledger.countersigns.v1",
  working_lesson: "journeyman.workingLesson.v1",
  reading_reach: "journeyman.readingReach.v1",
} as const;

/** The allow-list; the backend refuses any other name. */
export type RecordName = keyof typeof RECORD_KEYS;

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

/** The backend's documents, as of the last read or write. A removed record is absent. */
let cache: Partial<Record<RecordName, unknown>> = {};
/** The last backend failure (load or write), for the UI to report. Null when the last one worked. */
let lastError: string | null = null;

export function recordsError(): string | null {
  return lastError;
}

/** Listeners told when a save fails or recovers, so the app can say so (a console message reaches no learner). */
const errorListeners = new Set<() => void>();
export function subscribeRecordsError(listener: () => void): () => void {
  errorListeners.add(listener);
  return () => errorListeners.delete(listener);
}
function setLastError(e: string | null): void {
  if (e === lastError) return;
  lastError = e;
  for (const l of errorListeners) l();
}

function names(): RecordName[] {
  return Object.keys(RECORD_KEYS) as RecordName[];
}

/** Structural equality of two JSON values. The backend writes object keys in its own order. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(
    (k) =>
      Object.prototype.hasOwnProperty.call(b, k) &&
      sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

/**
 * Load every document from the backend, adopting the localStorage copies the first time. Call once,
 * before the first render; a no-op outside the app. A localStorage key is removed only after the
 * backend returned an equal value for it, so a failed or partial adoption never loses a record.
 */
export async function initRecords(): Promise<void> {
  if (!isTauri) return;
  try {
    let held = await invoke<Record<string, unknown>>("records_load_all");
    const local: Record<string, unknown> = {};
    for (const name of names()) {
      if (name in held) {
        // The backend's copy wins and a stale one is never adopted over it. The leftover browser copy
        // is older than the backend's (adopted, or superseded since), so it is removed: browser
        // storage holds preferences only, and a leftover copy would sit there unread for good.
        try {
          localStorage.removeItem(RECORD_KEYS[name]);
        } catch {
          /* storage unavailable: nothing to remove */
        }
        continue;
      }
      try {
        const raw = localStorage.getItem(RECORD_KEYS[name]);
        if (raw !== null) local[name] = JSON.parse(raw);
      } catch {
        // Unreadable here; left in place rather than adopted or removed.
      }
    }
    if (Object.keys(local).length) {
      held = await invoke<Record<string, unknown>>("records_adopt", {
        docs: local,
      });
      for (const [name, value] of Object.entries(local)) {
        if (sameJson(held[name], value)) {
          localStorage.removeItem(RECORD_KEYS[name as RecordName]);
        }
      }
    }
    cache = {};
    for (const name of names()) {
      if (held[name] !== undefined && held[name] !== null) {
        cache[name] = held[name];
      }
    }
    setLastError(null);
  } catch (e) {
    setLastError(String(e));
    console.error("learner records unavailable:", e);
  }
}

/** The stored text, outside the app only: what the localStorage-backed stores deserialize. */
function localRaw(name: RecordName): string | null {
  try {
    return localStorage.getItem(RECORD_KEYS[name]);
  } catch {
    return null;
  }
}

/** A record as JSON text, or null when there is none. In the app it is the cache, re-serialized. */
export function readRecordRaw(name: RecordName): string | null {
  if (!isTauri) return localRaw(name);
  return name in cache ? JSON.stringify(cache[name]) : null;
}

/** A record's value, or undefined when there is none (or, outside the app, it is not JSON). */
export function readRecord(name: RecordName): unknown {
  if (isTauri) return cache[name];
  const raw = localRaw(name);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/*
 * WRITES
 * ------
 * The cache changes synchronously, so a reader right after a write sees it. Persisting is one
 * promise chain per name: a write made while a put is in flight replaces any waiting write, so only
 * the latest value per name ever needs to reach the backend, and puts for one name never overlap
 * or arrive out of order.
 */
const waiting = new Map<RecordName, { value: unknown }>();
const draining = new Map<RecordName, Promise<void>>();

async function drain(name: RecordName): Promise<void> {
  for (let next = waiting.get(name); next; next = waiting.get(name)) {
    waiting.delete(name);
    try {
      await invoke("records_put", { name, value: next.value });
      setLastError(null);
    } catch (e) {
      // The cache still holds the value, so this run is consistent; the disk is behind. Reported,
      // and the next write for this name tries again.
      setLastError(String(e));
      console.error(`record ${name} was not saved:`, e);
    }
  }
  draining.delete(name);
}

/**
 * Store a record. The caller hands the value over: it is held by reference, so it should not be
 * mutated after a write without writing again.
 */
export function writeRecord(name: RecordName, value: unknown): void {
  if (!isTauri) {
    try {
      localStorage.setItem(RECORD_KEYS[name], JSON.stringify(value));
    } catch {
      // Storage full or unavailable. Records are best effort here; never break the app over one.
    }
    return;
  }
  cache[name] = value;
  persist(name, value);
}

/** `writeRecord` for a value already serialized (the debounced stores). Unparseable text is ignored. */
export function writeRecordRaw(name: RecordName, raw: string): void {
  if (!isTauri) {
    localStorage.setItem(RECORD_KEYS[name], raw);
    return;
  }
  writeRecord(name, JSON.parse(raw));
}

/** Remove a record. The backend keeps an explicit null, so a cleared log is never re-adopted. */
export function removeRecord(name: RecordName): void {
  if (!isTauri) {
    try {
      localStorage.removeItem(RECORD_KEYS[name]);
    } catch {
      /* nothing to do */
    }
    return;
  }
  delete cache[name];
  persist(name, null);
}

function persist(name: RecordName, value: unknown): void {
  waiting.set(name, { value });
  if (!draining.has(name)) draining.set(name, drain(name));
}

/** Resolves once every write made so far has reached the backend (or failed). */
export async function flushRecords(): Promise<void> {
  while (draining.size) await Promise.all([...draining.values()]);
}

/**
 * Delete every record: the pending writes are dropped (a late put must not recreate a file), the
 * in-flight ones are awaited, then the backend directory and the localStorage keys go. Part of
 * "Delete My Data".
 */
export async function clearRecords(): Promise<void> {
  for (const name of names()) {
    try {
      localStorage.removeItem(RECORD_KEYS[name]);
    } catch {
      /* nothing to do */
    }
  }
  if (!isTauri) return;
  waiting.clear();
  await flushRecords();
  cache = {};
  await invoke("records_clear");
}
