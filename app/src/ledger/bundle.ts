/**
 * The progress bundle — how a learner carries their record between devices with no backend (sync is a file the user moves via
 * their own storage, or by hand).
 *
 * Export gathers the whole cross-device picture: the ledger FOREST (every device's lineage), the
 * resume state, the light telemetry, and the attestations. Import VERIFIES the incoming ledger before
 * trusting a record of it, then MERGES — union of lineages (append-stable, so nothing is overwritten),
 * furthest resume position per lesson, deduped telemetry/attestations. Deterministic and idempotent:
 * importing the same bundle twice, or two devices importing each other, converge.
 *
 * Workspace snapshots are deliberately NOT carried: they are committed source files
 * and can be large; the bundle stays small and portable.
 */
import { type Forest, readForest, writeForest, mergeForest, verifyForest, rootOfRoots } from "./chain";
import { verifyDeviceSignatures } from "./deviceSignature";
import { type FlowPosition, readFlowProgress, writeFlowProgress, mergeFlowProgress } from "../flows/flowProgress";
import { type AnchorProof, readAnchorProofs, importAnchorProof } from "./anchor";
import { type Countersignature, readCountersignatures, storeCountersignature } from "./countersign";
import { type RecordName, readRecord, writeRecord } from "../records/store";
import { DebouncedPersistence } from "../utils/debouncedPersistence";
import { reloadTimeSeries } from "../utils/timeSeriesPacing";

// The learner's telemetry stores: append-mostly logs merged by exact-dup union. The bundle names
// them by the stable v1 keys they were stored under (the file format), and each is one record
// document (records/store.ts). Completed quiz sets (flows/quizSetState.ts) are an id array, so
// union is the right merge for them too.
const TELEMETRY_RECORDS: Record<string, RecordName> = {
  "journeyman.coverage.v1": "coverage_telemetry",
  "journeyman.scopeSignals.v1": "scope_telemetry",
  "journeyman.guardtrail.v1": "guard_trail",
  journeyman_time_series_v1: "time_series_pacing",
  "journeyman.quizSetComplete.v1": "quiz_set_complete",
};

export const BUNDLE_FORMAT = "journeyman-progress/2";

export interface ProgressBundle {
  format: typeof BUNDLE_FORMAT;
  exportedAt: string;
  /** One portable commitment over the whole forest — the record's cross-device identity. */
  rootOfRoots: string;
  lineages: Forest;
  flowProgress: Record<string, FlowPosition>;
  telemetry: Record<string, unknown>;
  anchors: AnchorProof[];
  countersignatures: Countersignature[];
}

function readTelemetry(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, name] of Object.entries(TELEMETRY_RECORDS)) {
    const value = readRecord(name);
    if (value !== undefined) out[k] = value;
  }
  return out;
}

/** Gather the whole record into a portable bundle. */
export async function buildProgressBundle(now: Date = new Date()): Promise<ProgressBundle> {
  const lineages = readForest();
  return {
    format: BUNDLE_FORMAT,
    exportedAt: now.toISOString(),
    rootOfRoots: await rootOfRoots(lineages),
    lineages,
    flowProgress: readFlowProgress(),
    telemetry: readTelemetry(),
    anchors: readAnchorProofs(),
    countersignatures: readCountersignatures(),
  };
}

export function serializeProgressBundle(bundle: ProgressBundle): string {
  return JSON.stringify(bundle, null, 2);
}

export interface ImportSummary {
  ok: boolean;
  reason?: string;
  lineagesBefore: number;
  lineagesAfter: number;
  sessionsAdded: number;
  flowsAfter: number;
}

function sessionCount(f: Forest): number {
  return Object.values(f).reduce((n, recs) => n + recs.length, 0);
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** When an array's items all carry a time (`t` or `timestamp`), the union is kept in time order: a log
 *  read later (the reading-time store extends its LAST session) must see the newest entry last. */
function timeOf(x: unknown): number | null {
  if (!isPlainObject(x)) return null;
  const t = x.t ?? x.timestamp;
  return typeof t === "number" ? t : null;
}

/**
 * Merge one store's local and incoming values: arrays union by exact JSON identity; objects merge key by
 * key, recursively, so a store kept as a container (`{ entries: [...] }`, `{ readingEvents: [...] }`)
 * merges its lists instead of keeping only one side; for anything else the local value wins, and a key
 * only the import has is taken.
 */
function mergeValue(local: unknown, incoming: unknown): unknown {
  if (local === undefined) return incoming;
  if (Array.isArray(local) && Array.isArray(incoming)) {
    const seen = new Set(local.map((x) => JSON.stringify(x)));
    const union = [...local, ...incoming.filter((x) => !seen.has(JSON.stringify(x)))];
    const times = union.map(timeOf);
    if (times.every((t) => t !== null)) {
      return union
        .map((x, i) => [x, times[i] as number] as const)
        .sort((a, b) => a[1] - b[1])
        .map(([x]) => x);
    }
    return union;
  }
  if (isPlainObject(local) && isPlainObject(incoming)) {
    const out: Record<string, unknown> = { ...local };
    for (const [k, v] of Object.entries(incoming)) out[k] = mergeValue(local[k], v);
    return out;
  }
  return local;
}

/** Per store, merge the local and incoming values (see `mergeValue`). */
function mergeTelemetry(local: Record<string, unknown>, incoming: Record<string, unknown>): Record<string, unknown> {
  return mergeValue(local, incoming) as Record<string, unknown>;
}

/**
 * The first lineage that fails verification, named for the import's reason, or null. Every chain is
 * checked first; then the device signatures, because a lineage rewritten and re-linked passes the
 * chain check and fails only there (deviceSignature.ts). Unsigned records, from before device keys,
 * are not refused.
 */
async function firstInvalidLineage(lineages: Forest): Promise<string | null> {
  const verdicts = await verifyForest(lineages);
  const broken = Object.entries(verdicts).find(([, v]) => !v.valid);
  if (broken) return `lineage ${broken[0]}: ${broken[1].reason ?? "invalid"}`;
  for (const [id, records] of Object.entries(lineages)) {
    const signatures = await verifyDeviceSignatures(records);
    if (signatures.invalidAt.length) {
      return `lineage ${id}: session ${signatures.invalidAt[0]} was changed after its device signed it`;
    }
  }
  return null;
}

/**
 * Import a bundle: verify its ledger, then merge it into this device's record. Never overwrites — it
 * unions. Rejects (changing nothing) if the file is not a bundle or its ledger fails verification.
 */
export async function importProgressBundle(json: string): Promise<ImportSummary> {
  // Save what the debounced stores hold in memory first. The merge reads the stored records; a store
  // that still had unsaved changes would then see the merged write as an outside change and drop them.
  DebouncedPersistence.flushAll();
  const before = readForest();
  const fail = (reason: string): ImportSummary => ({
    ok: false,
    reason,
    lineagesBefore: Object.keys(before).length,
    lineagesAfter: Object.keys(before).length,
    sessionsAdded: 0,
    flowsAfter: Object.keys(readFlowProgress()).length,
  });

  let bundle: ProgressBundle;
  try {
    bundle = JSON.parse(json) as ProgressBundle;
  } catch {
    return fail("that file is not valid JSON");
  }
  if (!bundle || bundle.format !== BUNDLE_FORMAT || typeof bundle.lineages !== "object") {
    return fail("that file is not a Journeyman progress bundle");
  }

  // Verify the incoming ledger before trusting a single record of it.
  const invalid = await firstInvalidLineage(bundle.lineages);
  if (invalid) return fail(`the imported record failed verification (${invalid})`);

  const mergedForest = await mergeForest(before, bundle.lineages);
  try {
    await writeForest(mergedForest);
  } catch (e) {
    return fail(String(e));
  }
  writeFlowProgress(mergeFlowProgress(readFlowProgress(), bundle.flowProgress ?? {}));

  const mergedTel = mergeTelemetry(readTelemetry(), bundle.telemetry ?? {});
  // Only the known stores: a bundle is a file from elsewhere, and it does not get to name a record.
  for (const [k, v] of Object.entries(mergedTel)) {
    const name = TELEMETRY_RECORDS[k];
    if (name) writeRecord(name, v);
  }
  // The reading-time store keeps its state in memory; it must read the merged record, or its next save
  // would write the pre-import state back over the import.
  reloadTimeSeries();

  for (const a of bundle.anchors ?? []) importAnchorProof(a); // dedups by root
  const haveSigs = new Set(readCountersignatures().map((c) => c.signature));
  for (const c of bundle.countersignatures ?? []) {
    if (!haveSigs.has(c.signature)) storeCountersignature(c);
  }

  return {
    ok: true,
    lineagesBefore: Object.keys(before).length,
    lineagesAfter: Object.keys(mergedForest).length,
    sessionsAdded: sessionCount(mergedForest) - sessionCount(before),
    flowsAfter: Object.keys(readFlowProgress()).length,
  };
}
