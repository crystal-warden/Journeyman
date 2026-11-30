/**
 * The practice record, version 2: the file a learner shares.
 *
 * Version 1 (transcript.ts) carries one device's chain and nothing else. Version 2 carries:
 *   - every device the learner studied on, each lineage with the hash-tree root over all its sessions;
 *   - the countersignatures over those lineages, so a witness's word travels with the record, with a
 *     consistency proof for one made before the lineage grew;
 *   - partial sharing: the learner may leave chapters out. Each session shown then carries an inclusion
 *     proof to its lineage's root, so nothing can be added, removed or altered, and the reader is told how
 *     many sessions were left out, never which;
 *   - a reserved `competencies` block, which content packs fill as they gain a competency map.
 *
 * Everything a reader is shown is recomputed by `verifyRecordV2` from the file alone. Version 1 files keep
 * verifying exactly as before (transcript.ts); new exports are version 2.
 */
import {
  computeContentId,
  hashRecord,
  lineageRoot,
  readForest,
  totalSeconds,
  activeSeconds,
  verifyChain,
  workCounts,
  type Forest,
  type SessionRecord,
} from "./chain";
import { buildTranscript, type Transcript } from "./transcript";
import {
  countersignatureSignatureHolds,
  readCountersignatures,
  verifyCountersignature,
  type Countersignature,
} from "./countersign";
import { consistencyProof, inclusionProof, verifyConsistency, verifyInclusion } from "./mmr";
import { deviceKeysOf, verifyDeviceSignatures, type SignatureReport } from "./deviceSignature";
import { activeCompetencies, type CompetencyMap } from "../content/competencies";

export interface LineageEntry {
  lineageId: string;
  /** Sessions in this lineage when the record was exported. */
  total: number;
  /** The hash-tree root over all `total` sessions (`lineageRoot`). */
  root: string;
  /** All sessions, or only those the learner chose to share, in order. */
  sessions: SessionRecord[];
  /** Present when sessions were left out: each shared session's inclusion proof, keyed by its position. */
  proofs?: Record<string, string[]>;
}

/** What a content pack says a chapter's gates prove (reserved; packs fill it as they gain a competency map). */
export interface Competency {
  pack: { id: string; version: string; contentHash: string };
  text: string;
}

export type RecordSummary = Omit<Transcript["summary"], "chainHead">;

export interface RecordV2 {
  version: 2;
  generatedAt: string;
  statement: string;
  disclosure: string;
  lineages: LineageEntry[];
  attestations: {
    countersignatures: Countersignature[];
    /** Keyed by countersignature `signature`: its root is a prefix of the lineage root exported. */
    consistency: Record<string, string[]>;
  };
  partial?: { sessionsLeftOut: number };
  summary: RecordSummary;
  competencies: Record<string, Competency>;
}

/**
 * What the file is, in the words a reader should use for it. Version 1's statement speaks of "this device";
 * version 2 spans the learner's devices, and may show only part of the record.
 */
export const STATEMENT_V2 =
  "A tamper-evident, content-addressed record of practice on the learner's devices. It attests that these " +
  "events were recorded against these curricula; it is not a certification, grade, or assessment, and it does " +
  "not assert that the time was attentively spent. The learner may have left some sessions out; the file says " +
  "how many.";

/** The summary over a set of sessions, in version 1's shape without the chain head (one chain no longer names it). */
function summarize(sessions: SessionRecord[], now: Date): RecordSummary {
  const ordered = [...sessions].sort((a, b) => a.started - b.started);
  const { summary } = buildTranscript(ordered, now);
  const rest: Partial<Transcript["summary"]> = { ...summary };
  delete rest.chainHead;
  return rest as RecordSummary;
}

export interface BuildOptions {
  /** Chapter ids whose sessions the learner chose not to share. */
  leaveOut?: ReadonlySet<string>;
  countersignatures?: Countersignature[];
  /** The pack competency map to copy entries from; defaults to the active pack's. */
  competencies?: CompetencyMap | null;
  now?: Date;
}

/** The pack's words for each shared chapter it covers, keyed as the record's chapter ids are. */
function competenciesFor(sessions: SessionRecord[], map: CompetencyMap | null): Record<string, Competency> {
  const out: Record<string, Competency> = {};
  if (!map) return out;
  const prefix = `${map.packId}@${map.release}:`;
  for (const { chapterId } of sessions) {
    if (out[chapterId] || !chapterId.startsWith(prefix)) continue;
    const text = map.chapters[chapterId.slice(prefix.length)];
    if (text) out[chapterId] = { pack: { id: map.packId, version: map.release, contentHash: map.contentHash }, text };
  }
  return out;
}

/** Build the shareable record from the learner's whole forest. */
export async function buildRecordV2(forest: Forest = readForest(), opts: BuildOptions = {}): Promise<RecordV2> {
  const now = opts.now ?? new Date();
  const leaveOut = opts.leaveOut ?? new Set<string>();
  const lineages: LineageEntry[] = [];
  const consistency: Record<string, string[]> = {};
  const countersignatures: Countersignature[] = [];
  let leftOut = 0;

  for (const lineageId of Object.keys(forest).sort()) {
    const all = forest[lineageId];
    if (!all.length) continue;
    const leaves = await Promise.all(all.map(computeContentId));
    const root = await lineageRoot(all);
    const shared = all.filter((r) => !leaveOut.has(r.chapterId));
    const entry: LineageEntry = { lineageId, total: all.length, root, sessions: shared };
    if (shared.length < all.length) {
      if (!(await verifyChain(all)).valid)
        throw new Error(`the record of device ${lineageId} does not verify; it cannot be shared in part`);
      entry.proofs = {};
      for (const r of shared) entry.proofs[String(r.seq)] = await inclusionProof(leaves, r.seq);
      leftOut += all.length - shared.length;
    }
    lineages.push(entry);

    // Only countersignatures that still verify against this device's sessions travel with the record.
    for (const cs of opts.countersignatures ?? readCountersignatures()) {
      if (cs.lineageId !== lineageId || !(await verifyCountersignature(cs, all)).valid) continue;
      countersignatures.push(cs);
      if (cs.count < all.length) consistency[cs.signature] = await consistencyProof(leaves, cs.count);
    }
  }

  const template = buildTranscript([], now);
  return {
    version: 2,
    generatedAt: now.toISOString(),
    statement: STATEMENT_V2,
    disclosure: template.disclosure,
    lineages,
    attestations: { countersignatures, consistency },
    ...(leftOut ? { partial: { sessionsLeftOut: leftOut } } : {}),
    summary: summarize(
      lineages.flatMap((l) => l.sessions),
      now,
    ),
    competencies: competenciesFor(
      lineages.flatMap((l) => l.sessions),
      opts.competencies === undefined ? activeCompetencies() : opts.competencies,
    ),
  };
}

export interface LineageVerdict {
  lineageId: string;
  total: number;
  shared: number;
  signatures: SignatureReport;
  deviceKeys: string[];
}

export interface CountersignatureVerdict {
  signer: string;
  statement: string;
  signedAt: string;
  lineageId: string;
  count: number;
}

export interface RecordV2Verdict {
  valid: boolean;
  reason?: string;
  sessions: number;
  totalSeconds: number;
  /** Active time recomputed from the sessions shown (chain.ts `activeSeconds`); set when the record verifies. */
  activeSeconds?: number;
  sessionsLeftOut: number;
  lineages: LineageVerdict[];
  countersignatures: CountersignatureVerdict[];
}

function fail(reason: string): RecordV2Verdict {
  return {
    valid: false,
    reason,
    sessions: 0,
    totalSeconds: 0,
    sessionsLeftOut: 0,
    lineages: [],
    countersignatures: [],
  };
}

/** The lineage's sessions are what its root commits to: the whole chain, or each shared session by its proof. */
async function lineageHolds(l: LineageEntry): Promise<string | null> {
  if (!Array.isArray(l.sessions) || !Number.isInteger(l.total) || l.sessions.length > l.total) {
    return `device ${l.lineageId}: the session count does not add up`;
  }
  if (l.sessions.length === l.total && !l.proofs) {
    const chain = await verifyChain(l.sessions);
    if (!chain.valid) return `device ${l.lineageId}: chain broken: ${chain.reason}`;
    if ((await lineageRoot(l.sessions)) !== l.root)
      return `device ${l.lineageId}: the sessions do not reproduce the record's root`;
    return null;
  }
  const seen = new Set<number>();
  for (const r of l.sessions) {
    if (!Number.isInteger(r.seq) || r.seq < 0 || r.seq >= l.total || seen.has(r.seq)) {
      return `device ${l.lineageId}: session ${r.seq} is not a position in its record`;
    }
    seen.add(r.seq);
    if ((await hashRecord(r)) !== r.hash)
      return `device ${l.lineageId}: session ${r.seq}'s content does not match its hash`;
    const proof = l.proofs?.[String(r.seq)];
    if (!proof || !(await verifyInclusion(await computeContentId(r), r.seq, l.total, proof, l.root))) {
      return `device ${l.lineageId}: session ${r.seq} is not part of the record its root commits to`;
    }
  }
  return null;
}

/** A countersignature carried in the record vouches for this lineage's sessions, whether or not all are shown. */
async function countersignatureHolds(
  cs: Countersignature,
  l: LineageEntry | undefined,
  proof: string[] | undefined,
): Promise<string | null> {
  const who = `the countersignature by ${cs.signer}`;
  if (!l) return `${who} is for a device record this file does not carry`;
  if (!(await countersignatureSignatureHolds(cs)))
    return `${who} does not verify: its statement or scope was changed after signing`;
  if (!Number.isInteger(cs.count) || cs.count < 1 || cs.count > l.total)
    return `${who} covers sessions the record does not hold`;
  if (cs.count === l.total) return cs.root === l.root ? null : `${who} is over sessions other than these`;
  if (l.sessions.length === l.total && !l.proofs) {
    return (await lineageRoot(l.sessions.slice(0, cs.count))) === cs.root
      ? null
      : `${who} is over sessions other than these`;
  }
  if (!proof || !(await verifyConsistency(cs.count, l.total, cs.root, l.root, proof))) {
    return `${who} cannot be shown to cover the first ${cs.count} sessions of this record`;
  }
  return null;
}

/** Verify a version 2 record from the file alone. */
export async function verifyRecordV2(rec: RecordV2): Promise<RecordV2Verdict> {
  if (rec?.version !== 2 || !Array.isArray(rec.lineages)) return fail("not a version 2 practice record");
  const lineages: LineageVerdict[] = [];
  const shown: SessionRecord[] = [];
  let leftOut = 0;
  for (const l of rec.lineages) {
    const broken = await lineageHolds(l);
    if (broken) return fail(broken);
    const signatures = await verifyDeviceSignatures(l.sessions);
    if (signatures.invalidAt.length) {
      return fail(
        `device ${l.lineageId}: session ${l.sessions[signatures.invalidAt[0]].seq} was changed after its device signed it`,
      );
    }
    lineages.push({
      lineageId: l.lineageId,
      total: l.total,
      shared: l.sessions.length,
      signatures,
      deviceKeys: deviceKeysOf(l.sessions),
    });
    shown.push(...l.sessions);
    leftOut += l.total - l.sessions.length;
  }
  if ((rec.partial?.sessionsLeftOut ?? 0) !== leftOut)
    return fail("the record misstates how many sessions were left out");

  const byId = new Map(rec.lineages.map((l) => [l.lineageId, l]));
  const countersignatures: CountersignatureVerdict[] = [];
  for (const cs of rec.attestations?.countersignatures ?? []) {
    const broken = await countersignatureHolds(
      cs,
      byId.get(cs.lineageId),
      rec.attestations.consistency?.[cs.signature],
    );
    if (broken) return fail(broken);
    countersignatures.push({
      signer: cs.signer,
      statement: cs.statement,
      signedAt: cs.signedAt,
      lineageId: cs.lineageId,
      count: cs.count,
    });
  }

  const seconds = totalSeconds(shown);
  if (Math.abs((rec.summary?.totalSeconds ?? -1) - seconds) > 0.001)
    return fail("summary totalSeconds does not follow from the sessions shown");
  const active = activeSeconds(shown);
  if (rec.summary?.activeSeconds !== undefined && Math.abs(rec.summary.activeSeconds - active) > 0.001) {
    return fail("summary activeSeconds does not follow from the sessions shown");
  }
  const work = workCounts(shown);
  const claimed = rec.summary?.work ?? {};
  for (const kind of new Set([...Object.keys(work), ...Object.keys(claimed)])) {
    if ((work[kind] ?? 0) !== (claimed[kind] ?? 0))
      return fail(`summary work count for "${kind}" does not follow from the sessions shown`);
  }
  return {
    valid: true,
    sessions: shown.length,
    totalSeconds: seconds,
    activeSeconds: active,
    sessionsLeftOut: leftOut,
    lineages,
    countersignatures,
  };
}
