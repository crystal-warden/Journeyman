/**
 * The workspace files the editor could not write, and why. A save that fails (the disk is full, the folder is not
 * writable) used to be logged to the console and nothing else: the learner saw an editor that looked saved. The failure
 * is kept here until that file is written, and `WorkspaceSaveNotice` shows it. The file on disk is untouched by a failed
 * save (the backend writes beside it and renames), and the text stays in the editor.
 */
export interface SaveFailure {
  path: string;
  message: string;
}

const failures = new Map<string, string>();
const listeners = new Set<() => void>();
let snapshot: readonly SaveFailure[] = [];
let retry: (() => void) | null = null;

function publish(): void {
  snapshot = [...failures].map(([path, message]) => ({ path, message }));
  for (const l of [...listeners]) l();
}

/** The sentence the learner reads: the backend's own words when it gave them, else the error as it came. */
export function saveFailureMessage(path: string, error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (text.includes("was not saved")) return text;
  return `${path} was not saved: ${text}. The copy on disk is unchanged.`;
}

export function reportSaveFailure(path: string, error: unknown): void {
  const message = saveFailureMessage(path, error);
  if (failures.get(path) === message) return;
  failures.set(path, message);
  publish();
}

/** A file was written (or no longer exists to write): its failure, if any, is over. */
export function clearSaveFailure(path: string): void {
  if (failures.delete(path)) publish();
}

/** A file, or a folder and everything in it, was deleted: there is nothing left to write. */
export function clearSaveFailuresUnder(path: string): void {
  let changed = false;
  for (const p of [...failures.keys()]) {
    if (p === path || p.startsWith(`${path}/`)) changed = failures.delete(p) || changed;
  }
  if (changed) publish();
}

export function clearAllSaveFailures(): void {
  if (failures.size === 0) return;
  failures.clear();
  publish();
}

export function saveFailures(): readonly SaveFailure[] {
  return snapshot;
}

export function subscribeSaveFailures(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The editor registers how to try the unsaved files again; the notice's button calls it. */
export function setSaveRetry(fn: (() => void) | null): void {
  retry = fn;
}

export function retrySaves(): void {
  retry?.();
}
