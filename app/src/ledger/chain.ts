/**
 * Phase 1 — the hash-chained practice ledger.
 *
 * Journeyman records what a learner actually did: which curriculum, for how long, and with what work
 * to show for it. The name earns this — apprentice → journeyman → master is an hours-based
 * progression, and trades have measured experience in logged hours for centuries.
 *
 * WHAT THIS CLAIMS, AND WHAT IT REFUSES TO
 * ----------------------------------------
 * The governing limit is that a timestamped record proves integrity of the RECORD, not integrity of the
 * SOURCE. Timestamping is not a truth oracle. Journeyman is local-first and the
 * learner owns the machine, so self-reported hours are forgeable — editing a file and re-chaining
 * produces a perfectly valid record of a lie.
 *
 * So this does not claim hours were honestly spent. It claims something narrower and actually true:
 * **this device recorded these events, against this curriculum, producing this work, and the record
 * has not changed since.** Chaining makes retroactive insertion require rewriting every later
 * record, which turns quiet edits into loud ones.
 *
 * The strength comes from WHAT is recorded, not from the chain. A study timer can only say the clock
 * ran; Journeyman is the IDE, the terminal and the grader, so it records compile results, quiz
 * grades and exercise completions — work *produced*, not time *claimed*. That is the C1 compensation
 * the OTS spec calls multi-sensor corroboration, and no competitor can copy it without also being
 * the IDE.
 *
 * ATTESTS, NEVER ADJUDICATES
 * -------------------------
 * The capability manifest locks the tutor as *assistive, not consequential*. Hours used to gate
 * apprenticeship or employment would be institutional credentialing — Annex III high-risk under the
 * EU AI Act, the classification this product is designed to stay out of. So Journeyman emits
 * evidence; a guild, employer or school decides what it is worth. Nothing here produces a pass, a
 * grade, or a certification.
 *
 * No idle detection, deliberately: a learner who leaves the app open overnight and answers one
 * question has answered one question, and the work product says so without surveilling them.
 *
 * ERASURE vs APPEND-ONLY — a real tension, resolved rather than ignored
 * --------------------------------------------------------------------
 * A purge right (GDPR art. 17 / CCPA) and a tamper-evident chain are structurally opposed: removing
 * record 3 is exactly what the chain exists to make detectable, so selective erasure and integrity
 * cannot both hold.
 *
 * Local-first dissolves most of it. The learner owns this ledger outright and can delete it **whole**
 * — `clearLedger`, and "Delete My Data", which clears all of localStorage. Erasure is therefore
 * total rather than selective, which is a stronger guarantee than partial redaction and costs the
 * chain nothing, because there is no chain left to verify.
 *
 * What local-first does NOT dissolve: a transcript that has been exported, or a countersignature a
 * witness holds, has left this device and is beyond the reach of any purge performed here. Both
 * carry that disclosure in the artifact itself (see `transcript.ts` and `countersign.ts`) so the
 * learner is told at the moment of sharing, not in a document nobody reads afterwards.
 */

import { invoke } from "@tauri-apps/api/core";
import { sha256Hex } from "../utils/sha256";
import { toHex } from "../utils/encoding";
import { clearSnapshots } from "./snapshot";
import { mth } from "./mmr";

export const STORAGE_KEY = "journeyman.ledger.v1";

/** The genesis link. A chain that starts anywhere else is not this learner's chain. */
export const GENESIS = "0".repeat(64);

/** Events are things the app OBSERVED, never things the learner asserted. */
export type EventKind =
  | "compile_ok"
  | "compile_failed"
  | "quiz_graded"
  | "exercise_passed"
  | "flow_step"
  /**
   * A workspace commit: `artifactHash` is the manifest hash of the committed files (see
   * snapshot.ts) and `detail` carries the message plus the verification result the APP ran at
   * commit time — a commit the app could not verify says "unverified" in the hashed entry rather
   * than being quietly trusted. A union extension only: `canonicalize` is untouched, so every
   * pre-existing record still verifies.
   */
  | "workspace_commit";

export interface WorkEvent {
  kind: EventKind;
  /** ms since epoch. */
  t: number;
  /** Chapter or lesson this belongs to, when applicable. */
  chapterId?: string;
  /** sha256 of the code/answer involved — content-addressed, never the content itself. */
  artifactHash?: string;
  /** Free-form detail the event type defines (grade, step id, error code). */
  detail?: string;
  /**
   * Who saw it, set by the backend (src-tauri/src/ledger/observed.rs): "observed" when the backend ran
   * the command and recorded its outcome, "reported" when the interface said it happened. Absent on
   * records written before the backend witnessed anything, and then left out of the canonical form,
   * so those records still verify.
   */
  source?: "observed" | "reported";
}

export interface SessionRecord {
  /** Monotonic index. Position in the chain, not an identifier to trust on its own. */
  seq: number;
  started: number;
  ended: number;
  chapterId: string;
  /**
   * Hash of the lesson flow document the session followed — "bind the logic, not just the output".
   * Proves WHICH curriculum was studied, not merely that time passed.
   */
  flowHash: string;
  events: WorkEvent[];
  /** Hash of the previous record. GENESIS for the first. */
  prevHash: string;
  /** Hash over this record's content AND prevHash. */
  hash: string;
  /**
   * Position-INDEPENDENT identity: sha256 over the record's content only (not `seq`/`prevHash`/
   * `hash`). The same session has the same `contentId` on any device and at any chain position, so it
   * is the merge/dedup key across a forest of lineages and the MMR leaf. Optional for back-compat —
   * `contentIdOf` computes it on demand for a pre-migration record that lacks it.
   */
  contentId?: string;
  /** The device lineage this record was appended on. Absent ⇒ the local lineage (pre-migration). */
  lineageId?: string;
  /** The writing device's public key and its Ed25519 signature over `hash` (src-tauri/src/ledger/device_key.rs),
   *  hex. Outside the canonical form; absent on records written before device keys existed. */
  deviceKey?: string;
  deviceSig?: string;
}

/** One event in canonical key order; `source` only when present (see `WorkEvent.source`). */
function canonicalEvent(e: WorkEvent) {
  return {
    kind: e.kind,
    t: e.t,
    chapterId: e.chapterId ?? null,
    artifactHash: e.artifactHash ?? null,
    detail: e.detail ?? null,
    ...(e.source ? { source: e.source } : {}),
  };
}

/**
 * Canonical serialization of a record's content, excluding its own hash.
 *
 * Stable key order matters: if two devices serialize the same record differently they compute
 * different hashes, and a transcript stops being verifiable anywhere but where it was made.
 */
export function canonicalize(record: Omit<SessionRecord, "hash">): string {
  const events = record.events.map(canonicalEvent);
  return JSON.stringify({
    seq: record.seq,
    started: record.started,
    ended: record.ended,
    chapterId: record.chapterId,
    flowHash: record.flowHash,
    events,
    prevHash: record.prevHash,
  });
}

export function hashRecord(record: Omit<SessionRecord, "hash">): Promise<string> {
  return sha256Hex(canonicalize(record));
}

/**
 * Canonical serialization of a record's CONTENT only — no `seq`, `prevHash`, or `hash`. This is what
 * makes `contentId` position-independent: the same session hashes the same regardless of where it
 * sits in a chain, which is what lets two devices' lineages be unioned and deduped, and is the leaf
 * the MMR commits.
 */
export function contentCanonicalize(
  record: Pick<SessionRecord, "started" | "ended" | "chapterId" | "flowHash" | "events">,
): string {
  const events = record.events.map(canonicalEvent);
  return JSON.stringify({
    started: record.started,
    ended: record.ended,
    chapterId: record.chapterId,
    flowHash: record.flowHash,
    events,
  });
}

/**
 * The record's `contentId`, using the stored value when present and computing it otherwise. For the
 * merge/dedup FAST PATH only — trusting a cached id there is harmless (worst case: a missed dedup).
 */
export function contentIdOf(record: SessionRecord): Promise<string> {
  return record.contentId ? Promise.resolve(record.contentId) : sha256Hex(contentCanonicalize(record));
}

/**
 * ALWAYS recompute the `contentId` from content — never trust a stored one. This is the integrity
 * path: it is what the MMR root and every attestation commit to, so a tampered session (even one that
 * kept a matching `contentId` field) changes the recomputed id and thus the root.
 */
export function computeContentId(record: SessionRecord): Promise<string> {
  return sha256Hex(contentCanonicalize(record));
}

/** A forest of lineages: one append-only chain per device, keyed by `lineageId`. */
export type Forest = Record<string, SessionRecord[]>;

/** This device's lineage id, minted once and stable, so its records are a distinct chain in the forest. */
export const LINEAGE_KEY = "journeyman.ledger.lineage.v1";
/** The forest (v2). Supersedes the flat v1 `STORAGE_KEY` chain, which is migrated in on first read. */
export const FOREST_KEY = "journeyman.ledger.forest.v2";

function randomId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return toHex(bytes);
}

/*
 * WHERE THE LEDGER LIVES
 * ----------------------
 * In the app, the backend owns it (src-tauri/src/ledger): a file in app data, every hash computed
 * and every record chained there. The webview holds a read cache, filled once by `initLedger`
 * before the first render, and asks the backend to append; it never writes a finished record.
 * localStorage holds the ledger only where there is no backend: the browser preview and the tests.
 * The first launch after the move adopts the localStorage ledger into the backend once, checks the
 * backend returned it unchanged, and only then removes the localStorage copy.
 */
const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

interface BackendLedger {
  version: number;
  lineageId: string;
  adopted: boolean;
  lineages: Forest;
}

/** The backend's ledger, as of the last read or write. Null until `initLedger`, and outside the app. */
let backend: BackendLedger | null = null;
/** Why the backend ledger could not be read, when it could not. Nothing is appended meanwhile. */
let backendError: string | null = null;

export function ledgerError(): string | null {
  return backendError;
}

/** The localStorage ledger: the pre-move store, and the only one outside the app. */
function readLocalForest(): Forest {
  try {
    const raw = localStorage.getItem(FOREST_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Forest) : {};
    }
    const legacy = localStorage.getItem(STORAGE_KEY);
    if (legacy) {
      const arr = JSON.parse(legacy);
      if (Array.isArray(arr) && arr.length) {
        const forest: Forest = {
          [localStorageLineageId()]: arr as SessionRecord[],
        };
        writeLocalForest(forest);
        return forest;
      }
    }
    return {};
  } catch {
    return {};
  }
}

function writeLocalForest(forest: Forest): void {
  try {
    localStorage.setItem(FOREST_KEY, JSON.stringify(forest));
  } catch {
    // Storage unavailable. The ledger is the learner's own record; never break the app over it.
  }
}

function localStorageLineageId(): string {
  try {
    let id = localStorage.getItem(LINEAGE_KEY);
    if (!id) {
      id = randomId();
      localStorage.setItem(LINEAGE_KEY, id);
    }
    return id;
  } catch {
    return "local"; // storage unavailable — a stable fallback so the app still runs
  }
}

/**
 * Load the ledger from the backend, adopting the localStorage ledger the first time. Call once,
 * before the first render; a no-op outside the app. A failure leaves the ledger unreadable and
 * unwritable for this run (reported by `ledgerError`), never silently empty and overwritable.
 */
export async function initLedger(): Promise<void> {
  if (!isTauri) return;
  try {
    let state = await invoke<BackendLedger>("ledger_state");
    if (!state.adopted) {
      const hadLineage = localStorage.getItem(LINEAGE_KEY);
      const local = readLocalForest();
      state = await invoke<BackendLedger>("ledger_adopt", {
        lineageId: hadLineage,
        lineages: local,
      });
      // Remove the localStorage copy only once the backend holds every record of it, byte for byte.
      const kept = Object.entries(local).every(([id, recs]) => {
        const held = state.lineages[id] ?? [];
        // Compared by canonical form and hash: the backend writes keys in its own order.
        return recs.every((r, i) => !!held[i] && held[i].hash === r.hash && canonicalize(held[i]) === canonicalize(r));
      });
      if (kept) {
        localStorage.removeItem(FOREST_KEY);
        localStorage.removeItem(STORAGE_KEY);
        localStorage.removeItem(LINEAGE_KEY);
      }
    }
    backend = state;
    backendError = null;
  } catch (e) {
    backend = null;
    backendError = String(e);
    console.error("practice ledger unavailable:", e);
  }
}

/** This device's lineage id. */
export function localLineageId(): string {
  if (isTauri) return backend?.lineageId ?? "local";
  return localStorageLineageId();
}

/** The whole forest. */
export function readForest(): Forest {
  if (isTauri) return structuredClone(backend?.lineages ?? {});
  return readLocalForest();
}

/**
 * Replace the forest with a merged one (bundle import). In the app the backend refuses a forest
 * that would rewrite or drop a session this device recorded, and the promise rejects.
 */
export async function writeForest(forest: Forest): Promise<void> {
  if (!isTauri) {
    writeLocalForest(forest);
    return;
  }
  if (!backend) throw new Error(backendError ?? "the practice ledger is not loaded");
  backend = await invoke<BackendLedger>("ledger_replace_lineages", {
    lineages: forest,
  });
}

/** The local lineage's records — the append-only chain this device writes. */
function read(): SessionRecord[] {
  return readForest()[localLineageId()] ?? [];
}

/** Replace the local lineage's records (localStorage only; the backend appends for itself). */
function write(records: SessionRecord[]): void {
  const forest = readLocalForest();
  forest[localLineageId()] = records;
  writeLocalForest(forest);
}

export function readLedger(): SessionRecord[] {
  return read();
}

/** Head of the chain — what a later anchor or countersignature commits to. */
export function chainHead(): string {
  const records = read();
  return records.length ? records[records.length - 1].hash : GENESIS;
}

export interface AppendInput {
  started: number;
  ended: number;
  chapterId: string;
  flowHash: string;
  events: WorkEvent[];
}

/** Append a session, chaining it to the current head. In the app the backend chains and hashes it. */
export async function appendSession(input: AppendInput): Promise<SessionRecord> {
  if (isTauri) {
    if (!backend) throw new Error(backendError ?? "the practice ledger is not loaded");
    const record = await invoke<SessionRecord>("ledger_append", { input });
    const lineage = backend.lineages[backend.lineageId] ?? [];
    backend.lineages[backend.lineageId] = [...lineage, record];
    return record;
  }
  const records = read();
  const prevHash = records.length ? records[records.length - 1].hash : GENESIS;
  const body = {
    seq: records.length,
    started: input.started,
    ended: input.ended,
    chapterId: input.chapterId,
    flowHash: input.flowHash,
    events: input.events,
    prevHash,
  };
  const record: SessionRecord = {
    ...body,
    hash: await hashRecord(body),
    contentId: await sha256Hex(contentCanonicalize(body)),
    lineageId: localLineageId(),
  };
  records.push(record);
  write(records);
  return record;
}

export interface VerifyResult {
  valid: boolean;
  /** Index of the first record that failed, or -1. */
  brokenAt: number;
  reason?: string;
  length: number;
}

/**
 * Re-walk the chain and confirm every link.
 *
 * Catches three distinct tampers: a rewritten record (its hash no longer matches its content), a
 * broken link (prevHash does not match the previous record's hash), and a resequenced or spliced
 * chain (seq out of order, or a genesis that is not GENESIS).
 */
export async function verifyChain(records: SessionRecord[] = read()): Promise<VerifyResult> {
  let prev = GENESIS;
  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (r.seq !== i) {
      return {
        valid: false,
        brokenAt: i,
        reason: `seq ${r.seq} at position ${i}`,
        length: records.length,
      };
    }
    if (r.prevHash !== prev) {
      return {
        valid: false,
        brokenAt: i,
        reason: "prevHash does not match the previous record",
        length: records.length,
      };
    }
    const recomputed = await hashRecord({
      seq: r.seq,
      started: r.started,
      ended: r.ended,
      chapterId: r.chapterId,
      flowHash: r.flowHash,
      events: r.events,
      prevHash: r.prevHash,
    });
    if (recomputed !== r.hash) {
      return {
        valid: false,
        brokenAt: i,
        reason: "record content does not match its hash",
        length: records.length,
      };
    }
    prev = r.hash;
  }
  return { valid: true, brokenAt: -1, length: records.length };
}

/** The MMR root committing a lineage's sessions — its portable, append-stable head. Recomputes each
 *  contentId from content (never trusts stored), so the root is tamper-evident. */
export function lineageRoot(records: SessionRecord[]): Promise<string> {
  return Promise.all(records.map(computeContentId)).then(mth);
}

/** One commitment over the whole forest — an MMR root of the per-lineage roots, lineages in id order.
 *  The portable, deterministic identity of a learner's cross-device record. */
export async function rootOfRoots(forest: Forest): Promise<string> {
  const ids = Object.keys(forest).sort();
  const roots = await Promise.all(ids.map((id) => lineageRoot(forest[id])));
  return mth(roots);
}

/** Union all records of two same-lineage arrays, deduped by `contentId`, ordered by (started, contentId). */
async function sortedUnion(a: SessionRecord[], b: SessionRecord[]): Promise<SessionRecord[]> {
  const seen = new Set<string>();
  const tagged: { rec: SessionRecord; cid: string }[] = [];
  for (const rec of [...a, ...b]) {
    const cid = await contentIdOf(rec);
    if (!seen.has(cid)) {
      seen.add(cid);
      tagged.push({ rec, cid });
    }
  }
  tagged.sort((x, y) => x.rec.started - y.rec.started || (x.cid < y.cid ? -1 : x.cid > y.cid ? 1 : 0));
  return tagged.map((t) => t.rec);
}

/**
 * Merge two forests into one — the cross-device union.
 *
 * Union by `lineageId`. Within a shared lineage, append-only means the shorter chain is a PREFIX of
 * the longer (checked by `contentId`), so the longer wins verbatim and its linear chain +
 * attestations stay intact. A pair that is NOT a prefix of the other is a genuine fork (tampering or
 * two writers under one id); it falls back to a deterministic deduped union so no record is lost.
 * **Deterministic, idempotent, convergent** — merging the same forest twice is a no-op, and two
 * devices that import each other end at the same forest.
 */
export async function mergeForest(local: Forest, incoming: Forest): Promise<Forest> {
  const out: Forest = {};
  for (const id of new Set([...Object.keys(local), ...Object.keys(incoming)])) {
    const a = local[id] ?? [];
    const b = incoming[id] ?? [];
    if (a.length === 0 || b.length === 0) {
      out[id] = a.length ? a : b;
      continue;
    }
    const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
    const sc = await Promise.all(shorter.map(contentIdOf));
    const lc = await Promise.all(longer.map(contentIdOf));
    out[id] = sc.every((c, i) => c === lc[i]) ? longer : await sortedUnion(a, b);
  }
  return out;
}

/** Verify every lineage's chain in a forest — the whole credential is sound iff each lineage is. */
export async function verifyForest(forest: Forest): Promise<Record<string, VerifyResult>> {
  const out: Record<string, VerifyResult> = {};
  for (const [id, records] of Object.entries(forest)) {
    out[id] = await verifyChain(records);
  }
  return out;
}

/**
 * Clear the ledger — and the workspace snapshots its commit entries name: a purged record must
 * not leave the code it described behind. "Delete My Data" covers it too: it clears localStorage
 * and the backend's `clear_workspace_data` removes the ledger file.
 */
export async function clearLedger(): Promise<void> {
  try {
    localStorage.removeItem(FOREST_KEY);
    localStorage.removeItem(STORAGE_KEY); // legacy v1 flat chain
    localStorage.removeItem(LINEAGE_KEY); // reset device identity too — erasure is total
  } catch {
    /* nothing to do */
  }
  await clearSnapshots();
  if (isTauri) {
    await invoke("ledger_clear");
    await initLedger();
  }
}

/** Total recorded session time in seconds: the sum of session spans, first event to last. Kept for records' summaries,
 *  which have always carried it; `activeSeconds` is what a reader is shown. */
export function totalSeconds(records: SessionRecord[] = read()): number {
  return records.reduce((n, r) => n + Math.max(0, (r.ended - r.started) / 1000), 0);
}

/**
 * A gap longer than this between two moments of recorded work is time away, not practice. A session spans its
 * first event to its last, so an app left open overnight with one run at each end spanned 16.7 hours (a new pack showed
 * "27.2 hours" after ten minutes).
 */
export const IDLE_GAP_SECONDS = 30 * 60;

/**
 * A session's active time: the gaps between its moments (its start, each event, its end) that are no longer than
 * `IDLE_GAP_SECONDS`. It is derived from the hashed timestamps alone, so a verifier recomputes it from the file; the
 * app still watches nothing but the work.
 */
export function sessionActiveSeconds(r: SessionRecord): number {
  const moments = [r.started, ...r.events.map((e) => e.t), r.ended]
    .filter((t) => Number.isFinite(t) && t >= r.started && t <= r.ended)
    .sort((a, b) => a - b);
  let seconds = 0;
  for (let i = 1; i < moments.length; i++) {
    const gap = (moments[i] - moments[i - 1]) / 1000;
    if (gap <= IDLE_GAP_SECONDS) seconds += gap;
  }
  return seconds;
}

/** Total active practice time in seconds (`sessionActiveSeconds`, summed). */
export function activeSeconds(records: SessionRecord[] = read()): number {
  return records.reduce((n, r) => n + sessionActiveSeconds(r), 0);
}

/** The pack a session belongs to: its chapter id is pack-qualified (`python@0.9.0-alpha:tut-02-01`). */
function packOf(chapterId: string): string {
  const at = chapterId.search(/[@:]/);
  return at > 0 ? chapterId.slice(0, at) : "other";
}

export interface PackTime {
  pack: string;
  seconds: number;
  sessions: number;
}

/** Active time and sessions per pack, most practised first: one total over every pack studied read as if it were
 *  the pack on screen (seen in use). */
export function timeByPack(records: readonly SessionRecord[]): PackTime[] {
  const rows = new Map<string, PackTime>();
  for (const r of records) {
    const pack = packOf(r.chapterId);
    const row = rows.get(pack) ?? { pack, seconds: 0, sessions: 0 };
    row.seconds += sessionActiveSeconds(r);
    row.sessions += 1;
    rows.set(pack, row);
  }
  return [...rows.values()].sort((a, b) => b.seconds - a.seconds || a.pack.localeCompare(b.pack));
}

/** Work-product counts by event kind — the part that is corroborated rather than claimed. */
export function workCounts(records: SessionRecord[] = read()): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of records) {
    for (const e of r.events) counts[e.kind] = (counts[e.kind] ?? 0) + 1;
  }
  return counts;
}

/** Who saw the work: the backend ("observed"), the interface ("reported"), or a record written before the
 *  backend witnessed anything ("earlier", which carries no source). */
export type WorkSource = "observed" | "reported" | "earlier";

/** Work-product counts by who saw it, then by event kind: the honest split of `workCounts`. */
export function workBySource(records: SessionRecord[] = read()): Record<WorkSource, Record<string, number>> {
  const out: Record<WorkSource, Record<string, number>> = { observed: {}, reported: {}, earlier: {} };
  for (const r of records) {
    for (const e of r.events) {
      const bucket = out[e.source ?? "earlier"];
      bucket[e.kind] = (bucket[e.kind] ?? 0) + 1;
    }
  }
  return out;
}
