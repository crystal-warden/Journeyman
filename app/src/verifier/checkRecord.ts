/**
 * Checking a practice record from its file alone: the one implementation behind every verifier.
 *
 * The app's "Verify a record", the standalone page (`verify-practice-record.html`) and the command-line
 * script (`verify_practice_record.mjs`) all call `checkPracticeRecord`, so they reach the same verdict in the
 * same words. The page and the script are built from this module (scripts/build_verifier.mjs) and carry no
 * key, no URL and no network call: a receiver checks a record without installing Journeyman and without
 * asking anyone.
 *
 * The verdict says what was checked and what that does not prove, because a "valid" with no qualification
 * would be read as more than it is.
 */
import { verifyTranscript, type Transcript, type TranscriptVerdict } from "../ledger/transcript";
import { describeSignatures } from "../ledger/deviceSignature";
import { verifyRecordV2, type RecordV2, type RecordV2Verdict } from "../ledger/recordV2";
import { extractEmbeddedRecord } from "./embed";
import { WORK_NAMES } from "./report";

export interface RecordCheck {
  /** True only when the chain, the device signatures and the summary all verify. */
  valid: boolean;
  /** The verdict in one paragraph: the same words the app shows. */
  verdict: string;
  /** What the record says about itself, for a reader to weigh; empty when it does not verify. */
  details: string[];
  /** What a valid verdict does not establish, stated every time. */
  limits: string[];
  /** The record itself, for the readable report; only when it verifies. */
  record?: Transcript | RecordV2;
  /** True when the record came out of a report page rather than a bare record file. */
  embedded?: boolean;
}

function hours(seconds: number): string {
  return (seconds / 3600).toFixed(1);
}

/** The verdict paragraph for a transcript's verification result: one wording, shared by every verifier. */
export function verdictSentence(verdict: TranscriptVerdict): string {
  if (!verdict.valid) return `Not valid: ${verdict.reason}`;
  return (
    `Valid. ${verdict.sessions} session(s), ${hours(verdict.activeSeconds ?? verdict.totalSeconds)} h of recorded practice. ` +
    `The record is internally consistent and has not been altered since it was written. ` +
    (verdict.signatures ? describeSignatures(verdict.signatures, verdict.deviceKeys ?? []) : "")
  ).trim();
}

const KEYBOARD =
  "It does not show who sat at the keyboard: a device key identifies the device that wrote the record, not a person.";
const GRADE =
  "It does not grade the work. The record counts observed work (programs built, tests run, questions answered); a reader decides what that is worth.";
const LIMITS = [
  KEYBOARD,
  GRADE,
  "It covers this copy only. A learner who studied on several devices may hold records this file does not include.",
  "No one else has vouched for it: a version 1 record carries no countersignatures.",
];
const LIMITS_V2 = [
  KEYBOARD,
  GRADE,
  "It covers the devices and sessions this file shows. Sessions the learner left out are counted, not shown.",
  "A countersignature shows that the named person signed with the key in the file. Who they are, and what their word is worth, is for you to judge.",
];

function looksLikeRecord(value: unknown): value is Transcript | RecordV2 {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { version?: unknown; records?: unknown; lineages?: unknown };
  return (v.version === 1 && Array.isArray(v.records)) || (v.version === 2 && Array.isArray(v.lineages));
}

/** The verdict paragraph for a version 2 record: what was shown, who signed it, who vouched for it. */
export function verdictSentenceV2(verdict: RecordV2Verdict): string {
  if (!verdict.valid) return `Not valid: ${verdict.reason}`;
  const devices = verdict.lineages.length;
  const parts = [
    `Valid. ${verdict.sessions} session(s) from ${devices} device(s), ${hours(verdict.activeSeconds ?? verdict.totalSeconds)} h of recorded practice` +
      (verdict.sessionsLeftOut
        ? `; the learner left out ${verdict.sessionsLeftOut} session(s), which this file does not show.`
        : "."),
    "Every session shown is part of its device's record and has not been altered since it was written.",
    ...verdict.lineages.map((l) => describeSignatures(l.signatures, l.deviceKeys)),
    ...verdict.countersignatures.map(
      (c) =>
        `Countersigned by ${c.signer} on ${c.signedAt.slice(0, 10)}, over the first ${c.count} session(s) of one device's record: "${c.statement}"`,
    ),
  ];
  return parts.filter(Boolean).join(" ");
}

function detailsOf(
  t: Pick<Transcript, "generatedAt" | "statement" | "disclosure"> & {
    summary: Pick<Transcript["summary"], "work" | "byChapter">;
  },
): string[] {
  const out: string[] = [];
  if (t.generatedAt) out.push(`Exported ${t.generatedAt}.`);
  if (t.statement) out.push(`The record states: ${t.statement}`);
  const work = Object.entries(t.summary?.work ?? {});
  if (work.length)
    out.push(`Work recorded: ${work.map(([kind, n]) => `${n} ${WORK_NAMES[kind] ?? kind}`).join(", ")}.`);
  const chapters = t.summary?.byChapter ?? [];
  if (chapters.length) {
    const named = chapters.map(
      (c) => `${c.chapterId} (${hours(c.activeSeconds ?? c.seconds)} h, ${c.sessions} session(s))`,
    );
    out.push(`Chapters studied: ${named.join("; ")}.`);
  }
  if (t.disclosure) out.push(t.disclosure);
  return out;
}

/** Check a practice record given as the text of its file. Never throws: an unreadable file is a verdict too. */
export async function checkPracticeRecord(text: string): Promise<RecordCheck> {
  // A report page (embed.ts) carries its record inside; every verifier takes either file.
  const embedded = /^\s*<!doctype html/i.test(text) ? extractEmbeddedRecord(text) : null;
  if (/^\s*<!doctype html/i.test(text) && embedded === null) {
    return { valid: false, verdict: "That page carries no practice record.", details: [], limits: [] };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(embedded ?? text);
  } catch (e) {
    return {
      valid: false,
      verdict: `Could not read that file as a practice record (${String(e)}).`,
      details: [],
      limits: [],
    };
  }
  if (!looksLikeRecord(parsed)) {
    return {
      valid: false,
      verdict:
        "That file is not a Journeyman practice record: it has no record list of a version this verifier reads. " +
        "(A progress backup is a different file and is not meant to be shared or checked here.)",
      details: [],
      limits: [],
    };
  }
  // Every check hashes and verifies with WebCrypto, which a browser offers only to a secure page: a file opened
  // from disk or an https address. A preview that shows the page any other way has none, and must say so
  // rather than fail without a word.
  if (!globalThis.crypto?.subtle) {
    return {
      valid: false,
      verdict:
        "This record could not be checked here: this view does not provide the browser's cryptography. " +
        "Save the verifier page to your computer and open the saved file, or open it from an https address.",
      details: [],
      limits: [],
    };
  }
  if (parsed.version === 2) {
    const v2 = await verifyRecordV2(parsed);
    return v2.valid
      ? {
          valid: true,
          verdict: verdictSentenceV2(v2),
          details: detailsOf(parsed),
          limits: LIMITS_V2,
          record: parsed,
          embedded: embedded !== null,
        }
      : { valid: false, verdict: verdictSentenceV2(v2), details: [], limits: [] };
  }
  const verdict = await verifyTranscript(parsed);
  // A record that fails says nothing a reader should repeat, so its own claims are shown only when it verifies.
  return verdict.valid
    ? {
        valid: true,
        verdict: verdictSentence(verdict),
        details: detailsOf(parsed),
        limits: LIMITS,
        record: parsed,
        embedded: embedded !== null,
      }
    : { valid: false, verdict: verdictSentence(verdict), details: [], limits: [] };
}
