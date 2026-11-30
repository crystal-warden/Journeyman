/**
 * Phase 2 — the transcript the learner owns.
 *
 * The point of the ledger is not that Journeyman keeps a record; it is that the *learner* holds one
 * they can hand to a guild, an employer, or a school. So the export is **self-verifying**: it
 * carries the chain, and `verifyTranscript` re-walks it from the file alone, with no access to the
 * device that produced it and no service to call.
 *
 * That property is what makes this local-first rather than merely offline. A transcript that could
 * only be checked by asking our server would make us a dependency in someone's employment decision —
 * exactly the position the assistive posture exists to avoid.
 *
 * WHAT IT DELIBERATELY DOES NOT CONTAIN
 * -------------------------------------
 * No pass, no grade, no certification, no "level". Journeyman attests; it never adjudicates. The
 * summary reports hours and work-product counts and the curricula those were against — a reader
 * decides what that is worth.
 *
 * No code, no answers, no prompts. Work is referenced by content hash only, so a transcript can be
 * shown to a stranger without exposing what the learner wrote.
 */

import {
  GENESIS,
  type SessionRecord,
  hashRecord,
  readLedger,
  activeSeconds,
  sessionActiveSeconds,
  totalSeconds,
  verifyChain,
  workCounts,
  workBySource,
  type WorkSource,
} from "./chain";
import { type SignatureReport, deviceKeysOf, verifyDeviceSignatures } from "./deviceSignature";

export interface ChapterSummary {
  chapterId: string;
  seconds: number;
  /** Active time (chain.ts `sessionActiveSeconds`); absent in transcripts made before 2026-10-17. */
  activeSeconds?: number;
  sessions: number;
  /** Distinct flow documents studied under this chapter. */
  flowHashes: string[];
}

export interface Transcript {
  version: 1;
  generatedAt: string;
  /** What this document is, in the words a reader should use for it. */
  statement: string;
  /**
   * Carried in the artifact, not merely in documentation, because it is true of THIS COPY.
   *
   * The learner can erase the ledger on their device at any time. This file cannot be recalled once
   * shared — it is outside the reach of that erasure. Saying so at the moment of export is the
   * cheap, honest version of a conversation that is otherwise had with a regulator.
   */
  disclosure: string;
  summary: {
    sessions: number;
    /** Session spans, first event to last, summed. */
    totalSeconds: number;
    /** The time a reader is shown: spans less any gap over 30 minutes between events (chain.ts `activeSeconds`).
     *  Absent in transcripts made before 2026-10-17; a verifier recomputes it from the records either way. */
    activeSeconds?: number;
    work: Record<string, number>;
    /** Absent in transcripts made before 2026-10-12, whose work is all "earlier". */
    workBySource?: Record<WorkSource, Record<string, number>>;
    byChapter: ChapterSummary[];
    chainHead: string;
  };
  /** The full chain, so the transcript verifies standalone. */
  records: SessionRecord[];
}

const DISCLOSURE =
  "This exported copy has left the device that produced it. The learner can delete the on-device " +
  "record at any time, but that deletion cannot reach copies already shared, including this one. " +
  "Anyone holding this file should treat it as a record they are responsible for.";

const STATEMENT =
  "A tamper-evident, content-addressed record of practice on this device. It attests that these " +
  "events were recorded against these curricula; it is not a certification, grade, or assessment, " +
  "and it does not assert that the time was attentively spent.";

export function buildTranscript(records: SessionRecord[] = readLedger(), now: Date = new Date()): Transcript {
  const byChapter = new Map<string, ChapterSummary>();
  for (const r of records) {
    const row = byChapter.get(r.chapterId) ?? {
      chapterId: r.chapterId,
      seconds: 0,
      activeSeconds: 0,
      sessions: 0,
      flowHashes: [] as string[],
    };
    row.seconds += Math.max(0, (r.ended - r.started) / 1000);
    row.activeSeconds = (row.activeSeconds ?? 0) + sessionActiveSeconds(r);
    row.sessions += 1;
    if (r.flowHash && !row.flowHashes.includes(r.flowHash)) row.flowHashes.push(r.flowHash);
    byChapter.set(r.chapterId, row);
  }

  return {
    version: 1,
    generatedAt: now.toISOString(),
    statement: STATEMENT,
    disclosure: DISCLOSURE,
    summary: {
      sessions: records.length,
      totalSeconds: totalSeconds(records),
      activeSeconds: activeSeconds(records),
      work: workCounts(records),
      /** The same counts split by who saw them (chain.ts `workBySource`). */
      workBySource: workBySource(records),
      byChapter: [...byChapter.values()].sort((a, b) => (a.chapterId < b.chapterId ? -1 : 1)),
      chainHead: records.length ? records[records.length - 1].hash : GENESIS,
    },
    records,
  };
}

export interface TranscriptVerdict {
  valid: boolean;
  reason?: string;
  brokenAt?: number;
  sessions: number;
  totalSeconds: number;
  /** Active time recomputed from the records (chain.ts `activeSeconds`); set when the transcript verifies. */
  activeSeconds?: number;
  /** Who signed the records (deviceSignature.ts). Absent when the chain itself failed. */
  signatures?: SignatureReport;
  /** The distinct device keys that signed, hex; one for a record kept on one device. */
  deviceKeys?: string[];
}

/** The verdict for a record whose device signature fails, or null when every signed record verifies. */
function signatureFailure(
  records: SessionRecord[],
  signatures: SignatureReport,
  deviceKeys: string[],
): TranscriptVerdict | null {
  if (!signatures.invalidAt.length) return null;
  const at = signatures.invalidAt[0];
  return {
    valid: false,
    reason: `session ${at} was changed after its device signed it: the device signature does not verify`,
    brokenAt: at,
    sessions: records.length,
    totalSeconds: 0,
    signatures,
    deviceKeys,
  };
}

/**
 * Verify a transcript using nothing but the transcript.
 *
 * Checks the chain, then the device signatures the records carry, and separately that the
 * *summary* agrees with the records — a transcript whose headline hours do not follow from its own
 * chain is exactly the forgery a casual reader would miss, because nobody recomputes a total by
 * hand. The signatures catch the other forgery: a record rewritten AND re-hashed, with every later
 * link redone, passes the chain and fails its signature.
 */
export async function verifyTranscript(transcript: Transcript): Promise<TranscriptVerdict> {
  const records = transcript.records ?? [];

  const chain = await verifyChain(records);
  if (!chain.valid) {
    return {
      valid: false,
      reason: `chain broken: ${chain.reason}`,
      brokenAt: chain.brokenAt,
      sessions: records.length,
      totalSeconds: 0,
    };
  }

  const signatures = await verifyDeviceSignatures(records);
  const deviceKeys = deviceKeysOf(records);
  const unsigned = signatureFailure(records, signatures, deviceKeys);
  if (unsigned) return unsigned;

  const head = records.length ? records[records.length - 1].hash : GENESIS;
  if (transcript.summary?.chainHead !== head) {
    return {
      valid: false,
      reason: "summary chainHead does not match the chain",
      sessions: records.length,
      totalSeconds: 0,
    };
  }

  const seconds = totalSeconds(records);
  if (Math.abs((transcript.summary?.totalSeconds ?? -1) - seconds) > 0.001) {
    return {
      valid: false,
      reason: "summary totalSeconds does not follow from the records",
      sessions: records.length,
      totalSeconds: seconds,
    };
  }

  const active = activeSeconds(records);
  if (transcript.summary?.activeSeconds !== undefined && Math.abs(transcript.summary.activeSeconds - active) > 0.001) {
    return {
      valid: false,
      reason: "summary activeSeconds does not follow from the records",
      sessions: records.length,
      totalSeconds: seconds,
    };
  }

  const work = workCounts(records);
  const claimed = transcript.summary?.work ?? {};
  for (const kind of new Set([...Object.keys(work), ...Object.keys(claimed)])) {
    if ((work[kind] ?? 0) !== (claimed[kind] ?? 0)) {
      return {
        valid: false,
        reason: `summary work count for "${kind}" does not follow from the records`,
        sessions: records.length,
        totalSeconds: seconds,
      };
    }
  }

  return {
    valid: true,
    sessions: records.length,
    totalSeconds: seconds,
    activeSeconds: active,
    signatures,
    deviceKeys,
  };
}

/** Human-readable summary — what a learner actually reads before deciding to share it. */
export function renderTranscript(transcript: Transcript): string {
  const s = transcript.summary;
  const hours = ((s.activeSeconds ?? s.totalSeconds) / 3600).toFixed(1);
  const lines = [
    "JOURNEYMAN — PRACTICE RECORD",
    transcript.generatedAt,
    "",
    transcript.statement,
    "",
    transcript.disclosure,
    "",
    `Sessions: ${s.sessions}    Recorded practice: ${hours} h`,
    "",
  ];
  const groups: [string, Record<string, number>][] = [
    ["Observed by Journeyman (it ran the command and recorded the outcome):", s.workBySource?.observed ?? {}],
    ["Reported by the interface (answers, lesson steps):", s.workBySource?.reported ?? {}],
    ["Recorded before Journeyman marked who saw it:", s.workBySource?.earlier ?? s.work],
  ];
  let any = false;
  for (const [title, counts] of groups) {
    const work = Object.entries(counts).sort();
    if (!work.length) continue;
    any = true;
    lines.push(title);
    for (const [kind, n] of work) lines.push(`  ${kind.padEnd(18)}${n}`);
  }
  if (!any) lines.push("Work: none recorded");

  lines.push("", "By chapter:");
  if (!s.byChapter.length) lines.push("  none recorded");
  for (const c of s.byChapter) {
    lines.push(
      `  ${c.chapterId.padEnd(38)}${(c.seconds / 3600).toFixed(1)} h   ` +
        `${c.sessions} session(s)   curriculum ${c.flowHashes.map((h) => h.slice(0, 8)).join(", ") || "-"}`,
    );
  }
  lines.push("", `Chain head: ${s.chainHead}`);
  lines.push("Verify with: verifyTranscript(transcript) — no network, no service.");
  return lines.join("\n");
}

/** Re-export so a verifier needs only this module. */
export { hashRecord };
