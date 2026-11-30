import { invoke } from "@tauri-apps/api/core";
import { sha256Hex } from "../utils/sha256";
import { readRecord, removeRecord, writeRecord } from "../records/store";

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

/**
 * Content-addressed workspace snapshots — the storage half of "Commit to Record".
 *
 * A commit's chain entry carries the MANIFEST HASH (and the verification result the app itself
 * ran); the bytes live here, keyed by that hash. Git-style, not git: no dependency, no staging,
 * just content addressing over the hash chain the ledger already has. The split keeps the honesty
 * rule intact — the chain proves WHAT existed and whether it compiled; this store merely lets the
 * learner look at it again.
 *
 * Privacy posture is the ledger's, extended: snapshots are learner code, local only. The
 * transcript export carries hashes, never these bytes, and whole-ledger deletion
 * (`clearLedger` / "Delete My Data") removes the snapshots with the chain — a purged record must
 * not leave the code it described behind.
 *
 * In the app each snapshot is its own file, named by its manifest hash and written once
 * (src-tauri/src/records/snapshots.rs), and the backend recomputes the hash before storing. The
 * snapshots used to share one record document, which every commit rewrote whole and which would one
 * day pass the record size bound; `migrateSnapshots` moves an old document's snapshots out once.
 * Outside the app (the browser preview, the tests) they stay in that one record document.
 */

export const SNAPSHOT_KEY = "journeyman.snapshots.v1";

export interface WorkspaceSnapshot {
  /** Relative path → file content, exactly as committed. */
  files: Record<string, string>;
  /** ms since epoch, when the snapshot was stored. */
  t: number;
}

/**
 * The manifest hash: sha256 over the sorted `[path, sha256(content)]` pairs. Path-order
 * independent, content-sensitive — the same identity a verifier recomputes from exported files.
 */
export async function manifestHash(files: Record<string, string>): Promise<string> {
  const entries = await Promise.all(
    Object.keys(files)
      .sort()
      .map(async (path) => [path, await sha256Hex(files[path])]),
  );
  return sha256Hex(JSON.stringify(entries));
}

function readAll(): Record<string, WorkspaceSnapshot> {
  const parsed = readRecord("workspace_snapshots");
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  return parsed as Record<string, WorkspaceSnapshot>;
}

function writeAll(all: Record<string, WorkspaceSnapshot>): void {
  try {
    writeRecord("workspace_snapshots", all);
  } catch {
    // Same posture as the chain: storage failure never breaks the app. The commit entry still
    // lands in the ledger; only the review-the-bytes convenience is lost.
  }
}

/** Store a snapshot content-addressed; returns its manifest hash. Idempotent by construction. In the app a
 *  refusal (a workspace past the size bound) rejects with the backend's reason, so the commit records nothing. */
export async function storeSnapshot(files: Record<string, string>): Promise<string> {
  const hash = await manifestHash(files);
  if (isTauri) {
    await invoke("snapshot_put", { hash, files, t: Date.now() });
    return hash;
  }
  const all = readAll();
  if (!(hash in all)) {
    all[hash] = { files, t: Date.now() };
    writeAll(all);
  }
  return hash;
}

/** The snapshot a commit entry's artifactHash names, or null when absent. */
export async function readSnapshot(hash: string): Promise<WorkspaceSnapshot | null> {
  if (isTauri) return invoke<WorkspaceSnapshot | null>("snapshot_get", { hash });
  return readAll()[hash] ?? null;
}

/** Move the snapshots of the old single document into their own files, once; then drop the document. */
export async function migrateSnapshots(): Promise<void> {
  if (!isTauri) return;
  const old = readAll();
  try {
    for (const [hash, snap] of Object.entries(old)) {
      await invoke("snapshot_put", { hash, files: snap.files, t: snap.t });
    }
    if (Object.keys(old).length) removeRecord("workspace_snapshots");
  } catch (e) {
    // Left in the old document, to try again next launch; nothing is lost.
    console.error("workspace snapshots not migrated:", e);
  }
}

/** Remove every snapshot. Called by `clearLedger` — deletion covers the code, not just the chain. */
export async function clearSnapshots(): Promise<void> {
  try {
    removeRecord("workspace_snapshots");
  } catch {
    /* nothing to do */
  }
  if (isTauri) await invoke("snapshots_clear");
}
