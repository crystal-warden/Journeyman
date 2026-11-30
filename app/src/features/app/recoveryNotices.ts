import { invoke } from "@tauri-apps/api/core";

/**
 * What the backend set aside or restored at start because a file of the learner's was damaged (a record document set
 * aside, the ledger restored from its backup; src-tauri/src/platform/quarantine.rs). The backend hands each notice over
 * once, so asking again returns nothing new, and the learner reads it once.
 */
export interface RecoveryNoticeItem {
  what: string;
  message: string;
}

let notices: readonly RecoveryNoticeItem[] = [];
const listeners = new Set<() => void>();

function publish(next: readonly RecoveryNoticeItem[]): void {
  notices = next;
  for (const l of [...listeners]) l();
}

export function recoveryNotices(): readonly RecoveryNoticeItem[] {
  return notices;
}

export function subscribeRecoveryNotices(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Ask the backend what it recovered. Call after the records and the ledger are read. Outside the app, nothing. */
export async function loadRecoveryNotices(): Promise<void> {
  try {
    const fresh = await invoke<RecoveryNoticeItem[] | null>("recovery_notices");
    if (Array.isArray(fresh) && fresh.length > 0) publish([...notices, ...fresh]);
  } catch {
    // No backend (the dev browser) or it could not say: there is nothing to show.
  }
}

export function dismissRecoveryNotices(): void {
  if (notices.length > 0) publish([]);
}
