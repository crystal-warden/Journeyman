/**
 * Shared debounced persistence discipline modeled on SessionAccumulator.
 *
 * Coalesces frequent record writes (e.g. whole-array reads-and-rewrites on append) into a single
 * trailing storage write after a 1–5 second window, while guaranteeing immediate visibility for
 * in-memory readers, flushing on `visibilitychange` (hidden) and page unload (`beforeunload`/`pagehide`),
 * and preserving the "Delete My Data" guarantee by canceling pending timers on clear.
 */

import { readRecordRaw, removeRecord, writeRecordRaw, type RecordName } from "../records/store";

const registry = new Set<DebouncedPersistence<unknown>>();

// Remove the junk key the old Storage.clear hook left in real browsers: a function's source text under
// the key "clear". Only that exact shape is removed; nothing else is ever named "clear".
try {
  const stray = typeof localStorage !== "undefined" ? localStorage.getItem("clear") : null;
  if (stray && stray.startsWith("function")) localStorage.removeItem("clear");
} catch {
  /* storage unavailable */
}

if (typeof window !== "undefined") {
  const handleFlushAll = () => {
    for (const instance of registry) {
      instance.flush();
    }
  };

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden" || document.hidden) {
        handleFlushAll();
      }
    });
  }

  window.addEventListener("beforeunload", handleFlushAll);
  window.addEventListener("pagehide", handleFlushAll);
}

export interface DebouncedPersistenceOptions<T> {
  /** The record document this persists (records/store.ts): the backend in the app, localStorage elsewhere. */
  record: RecordName;
  debounceMs?: number; // Default: 2000 ms (1-5s trailing debounce)
  initialValue: T;
  deserialize?: (raw: string) => T;
  serialize?: (val: T) => string;
}

export class DebouncedPersistence<T> {
  private record: RecordName;
  private debounceMs: number;
  private initialValue: T;
  private deserialize: (raw: string) => T;
  private serialize: (val: T) => string;

  private inMemoryValue: T | null = null;
  private dirty = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastWrittenRaw: string | null = null;
  private currentStorageRef: unknown = null;

  constructor(options: DebouncedPersistenceOptions<T>) {
    this.record = options.record;
    this.debounceMs = options.debounceMs ?? 2000;
    this.initialValue = options.initialValue;
    this.deserialize =
      options.deserialize ??
      ((raw: string) => {
        try {
          return JSON.parse(raw) as T;
        } catch {
          return options.initialValue;
        }
      });
    this.serialize = options.serialize ?? ((val: T) => JSON.stringify(val));

    registry.add(this as unknown as DebouncedPersistence<unknown>);
  }

  private checkStorageContext(): void {
    if (typeof globalThis === "undefined") return;
    const storage = (globalThis as Record<string, unknown>).localStorage;
    if (storage && storage !== this.currentStorageRef) {
      // A different storage object (a test swapping localStorage) means a fresh start. This used to
      // also replace `localStorage.clear` with a hook; in a real browser that assignment stores a
      // string under the key "clear" instead (found in a real store), so "Delete
      // My Data" calls resetAllInMemory itself and nothing patches the Storage object.
      this.currentStorageRef = storage;
      this.resetInMemory();
    }
  }

  /**
   * Return current state. If dirty and storage has not been externally modified, returns inMemoryValue.
   * If storage was modified externally (or cleared), resets dirty and reads fresh from storage.
   */
  get(): T {
    this.checkStorageContext();

    let currentRaw: string | null = null;
    try {
      currentRaw = readRecordRaw(this.record);
    } catch {
      // storage read error
    }

    // Check if external code (or test reset) modified localStorage under us
    if (currentRaw !== this.lastWrittenRaw) {
      if (this.timer !== null) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      this.dirty = false;
      this.inMemoryValue = null;
      this.lastWrittenRaw = currentRaw;
    }

    if (this.dirty && this.inMemoryValue !== null) {
      return this.inMemoryValue;
    }

    if (currentRaw !== null) {
      return this.deserialize(currentRaw);
    }

    return this.initialValue;
  }

  /**
   * Update the in-memory value and schedule a trailing debounced write.
   */
  set(value: T): void {
    this.get();
    this.inMemoryValue = value;
    this.dirty = true;
    this.schedule();
  }

  /**
   * Update the state using a transformer function.
   */
  update(fn: (prev: T) => T): T {
    const next = fn(this.get());
    this.set(next);
    return next;
  }

  /**
   * Schedule the trailing debounce write.
   */
  private schedule(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.flush();
    }, this.debounceMs);
  }

  /**
   * Synchronously flush pending changes to storage if dirty.
   */
  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.dirty || this.inMemoryValue === null) {
      return;
    }
    try {
      const raw = this.serialize(this.inMemoryValue);
      writeRecordRaw(this.record, raw);
      this.lastWrittenRaw = raw;
      this.dirty = false;
      this.inMemoryValue = null;
    } catch {
      // Storage full or disabled; best effort
    }
  }

  /**
   * Clear the storage item and cancel any pending writes.
   */
  clear(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.dirty = false;
    this.inMemoryValue = null;
    this.lastWrittenRaw = null;
    try {
      removeRecord(this.record);
    } catch {
      // Storage unavailable
    }
  }

  /**
   * Reset in-memory state without deleting from storage.
   */
  resetInMemory(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.dirty = false;
    this.inMemoryValue = null;
    this.lastWrittenRaw = null;
  }

  /**
   * Check if there are pending unwritten changes.
   */
  isDirty(): boolean {
    return this.dirty;
  }

  /**
   * Flush all registered instances.
   */
  static flushAll(): void {
    for (const instance of registry) {
      instance.flush();
    }
  }

  /**
   * Clear all registered instances.
   */
  static clearAll(): void {
    for (const instance of registry) {
      instance.clear();
    }
  }

  /**
   * Reset in-memory cache for all registered instances.
   */
  static resetAllInMemory(): void {
    for (const instance of registry) {
      instance.resetInMemory();
    }
  }
}

/** A bounded log kept as one record document: the newest entries, and how many older ones were dropped. */
export interface LogContainer<E> {
  version: 1;
  entries: E[];
  droppedCount: number;
}

function emptyLog<E>(): LogContainer<E> {
  return { version: 1, entries: [], droppedCount: 0 };
}

function deserializeLog<E>(raw: string): LogContainer<E> {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return { version: 1, entries: parsed as E[], droppedCount: 0 };
    if (parsed && typeof parsed === "object" && Array.isArray(parsed.entries)) {
      return {
        version: 1,
        entries: parsed.entries as E[],
        droppedCount: typeof parsed.droppedCount === "number" ? parsed.droppedCount : 0,
      };
    }
  } catch {
    // A corrupt log is not worth breaking the app over, so it reads as empty.
  }
  return emptyLog();
}

/**
 * A log of at most `maxEntries` entries on a debounced record. Appending past the bound drops the oldest entries and
 * counts them. The guard's trail and the scope gate's telemetry are both this, so Delete My Data's `clearAll` and the
 * flush on hide reach them like any other instance.
 */
export function createBoundedLog<E>(options: { record: RecordName; maxEntries: number; debounceMs?: number }) {
  const persistence = new DebouncedPersistence<LogContainer<E>>({
    record: options.record,
    debounceMs: options.debounceMs ?? 2000,
    initialValue: emptyLog<E>(),
    deserialize: deserializeLog<E>,
  });
  return {
    append(entry: E): void {
      persistence.update((container) => {
        let entries = [...container.entries, entry];
        let droppedCount = container.droppedCount;
        if (entries.length > options.maxEntries) {
          droppedCount += entries.length - options.maxEntries;
          entries = entries.slice(-options.maxEntries);
        }
        return { version: 1, entries, droppedCount };
      });
    },
    container: (): LogContainer<E> => persistence.get(),
    entries: (): E[] => persistence.get().entries,
    clear: (): void => persistence.clear(),
    flush: (): void => persistence.flush(),
  };
}
