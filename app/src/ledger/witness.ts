/**
 * Countersigning between two people, with no organisation and no server.
 *
 * 1. The learner exports a SIGNING REQUEST: their practice record (the same file they would share anyway) and
 *    the exact thing to be signed, the lineage, how many sessions, and the root those sessions commit to.
 * 2. The witness (an instructor, a mentor, a study-group lead) opens it in their own Journeyman. The app checks
 *    the record with the same verifier a receiver uses, and checks that the root really is those sessions;
 *    the witness reads the summary and writes their name and statement in their own words.
 * 3. Signing produces a COUNTERSIGNATURE FILE: the countersignature (countersign.ts) and, from the same key and
 *    the same sessions, an Open Badges 3.0 credential (integration/openbadge.ts) for a wallet or an LMS.
 * 4. The learner imports it. It is kept only if it verifies against their own record.
 *
 * Who the witness is stays outside the software, as countersign.ts says: the file carries the name they typed
 * and their public key, and a reader decides what that person's word is worth.
 */
import { lineageRoot, localLineageId, readForest, type SessionRecord } from "./chain";
import { buildTranscript, verifyTranscript, type Transcript } from "./transcript";
import {
  countersign,
  readCountersignatures,
  storeCountersignature,
  verifyCountersignature,
  type Countersignature,
} from "./countersign";
import { issueOpenBadgeCredential, verifyOpenBadgeCredential } from "../integration/openbadge";
import { witnessKey } from "./witnessKey";

export const REQUEST_FORMAT = "journeyman-signing-request/1";
export const COUNTERSIGNATURE_FORMAT = "journeyman-countersignature/1";

export interface SigningRequest {
  format: typeof REQUEST_FORMAT;
  createdAt: string;
  lineageId: string;
  /** The sessions to be signed: the first `count` of the lineage, which is all of it at request time. */
  count: number;
  /** The root those sessions commit to (`lineageRoot`), so the witness signs exactly what they read. */
  root: string;
  /** Who an Open Badge should name, when the learner wants one (an email or a DID). Never invented. */
  badgeFor?: string;
  /** The practice record itself, so the witness can check and read what they are asked to sign. */
  record: Transcript;
}

export interface CountersignatureFile {
  format: typeof COUNTERSIGNATURE_FORMAT;
  countersignature: Countersignature;
  /** The same attestation as an Open Badges 3.0 credential (compact JWS, ES256). */
  openBadge?: string;
}

/** The learner's request for a countersignature over everything this device has recorded. */
export async function buildSigningRequest(
  records: SessionRecord[] = readForest()[localLineageId()] ?? [],
  lineageId: string = localLineageId(),
  badgeFor?: string,
  now: Date = new Date(),
): Promise<SigningRequest> {
  return {
    format: REQUEST_FORMAT,
    createdAt: now.toISOString(),
    lineageId,
    count: records.length,
    root: await lineageRoot(records),
    ...(badgeFor?.trim() ? { badgeFor: badgeFor.trim() } : {}),
    record: buildTranscript(records, now),
  };
}

export interface RequestCheck {
  ok: boolean;
  reason?: string;
  request?: SigningRequest;
}

/** The witness's check of a request, before they read it: the record verifies and the root is its sessions. */
export async function checkSigningRequest(text: string): Promise<RequestCheck> {
  let req: SigningRequest;
  try {
    req = JSON.parse(text) as SigningRequest;
  } catch (e) {
    return { ok: false, reason: `That file is not a signing request (${String(e)}).` };
  }
  if (req?.format !== REQUEST_FORMAT || !req.record || !Array.isArray(req.record.records)) {
    return { ok: false, reason: "That file is not a Journeyman signing request." };
  }
  const verdict = await verifyTranscript(req.record);
  if (!verdict.valid) return { ok: false, reason: `The record in this request does not verify: ${verdict.reason}` };
  const records = req.record.records;
  if (req.count !== records.length || req.count === 0) {
    return { ok: false, reason: "The request asks for a signature over sessions its record does not hold." };
  }
  if (records.some((r) => r.lineageId !== undefined && r.lineageId !== req.lineageId)) {
    return { ok: false, reason: "The record's sessions belong to another lineage than the request names." };
  }
  if ((await lineageRoot(records.slice(0, req.count))) !== req.root) {
    return { ok: false, reason: "The request's root is not the root of its record's sessions." };
  }
  return { ok: true, request: req };
}

/** The witness signs a checked request, in their own words. */
export async function signRequest(
  req: SigningRequest,
  witness: { name: string; statement: string; badge: boolean },
  now: Date = new Date(),
): Promise<CountersignatureFile> {
  if (!witness.name.trim() || !witness.statement.trim())
    throw new Error("a countersignature needs a name and a statement");
  const { signer } = await witnessKey();
  const records = req.record.records.slice(0, req.count);
  const cs = await countersign(signer, {
    signer: witness.name.trim(),
    statement: witness.statement.trim(),
    count: req.count,
    lineageId: req.lineageId,
    records,
    now,
  });
  if (cs.root !== req.root) throw new Error("the signed root differs from the request's; nothing was signed");
  const file: CountersignatureFile = { format: COUNTERSIGNATURE_FORMAT, countersignature: cs };
  if (witness.badge) {
    const { jwt } = await issueOpenBadgeCredential(signer, {
      signer: cs.signer,
      statement: cs.statement,
      count: cs.count,
      root: cs.root,
      lineageId: cs.lineageId,
      subjectId: req.badgeFor,
      now,
    });
    file.openBadge = jwt;
  }
  return file;
}

export interface ImportResult {
  ok: boolean;
  message: string;
  /** The verified Open Badge, for the learner to save to a wallet; absent when the file carried none. */
  openBadge?: string;
}

/**
 * The learner imports a countersignature file. It is kept only if it verifies against the sessions it covers in
 * their own record, and its Open Badge, when present, verifies and names the same sessions.
 */
export async function importCountersignature(
  text: string,
  forest: Record<string, SessionRecord[]> = readForest(),
): Promise<ImportResult> {
  let file: CountersignatureFile;
  try {
    file = JSON.parse(text) as CountersignatureFile;
  } catch (e) {
    return { ok: false, message: `That file is not a countersignature (${String(e)}).` };
  }
  if (file?.format !== COUNTERSIGNATURE_FORMAT || !file.countersignature) {
    return { ok: false, message: "That file is not a Journeyman countersignature." };
  }
  const cs = file.countersignature;
  const records = forest[cs.lineageId];
  if (!records) return { ok: false, message: "This countersignature covers a record this device does not hold." };
  const verdict = await verifyCountersignature(cs, records);
  if (!verdict.valid) return { ok: false, message: `The countersignature does not verify: ${verdict.reason}.` };
  if (file.openBadge) {
    const badge = await verifyOpenBadgeCredential(file.openBadge);
    const evidence = badge.credential?.evidence?.[0]?.id ?? "";
    if (!badge.valid || !evidence.endsWith(`:root:${cs.root}`)) {
      return {
        ok: false,
        message: "The Open Badge in this file does not verify for the same sessions; nothing was kept.",
      };
    }
  }
  if (readCountersignatures().some((c) => c.signature === cs.signature)) {
    return {
      ok: true,
      message: `Already kept: ${cs.signer}'s countersignature over ${cs.count} session(s).`,
      openBadge: file.openBadge,
    };
  }
  storeCountersignature(cs);
  return {
    ok: true,
    message: `Kept: ${cs.signer} countersigned ${cs.count} session(s) of your record.`,
    openBadge: file.openBadge,
  };
}
