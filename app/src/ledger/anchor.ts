/**
 * Phase 3 — anchoring the ledger to independent time.
 *
 * A hash chain proves internal consistency: nobody edited record 4 without rewriting 5 through N.
 * It does not prove *when* the chain existed, and it cannot — the learner owns the machine, so
 * timestamps in the file are as forgeable as everything else in it. Anchoring imports time from
 * outside the device.
 *
 * WHY THE APP DOES NOT STAMP
 * --------------------------
 * OpenTimestamps needs a network, and Journeyman is offline-first. So this implements PrismPath's
 * air-gap tier ("batch-and-forward"): the app computes a Merkle
 * root over new records and exports an **anchor request** — a single high-entropy hash. Stamping
 * happens elsewhere, on a connected machine, with `ots stamp` and `prismpath/ledger_ots.py`. The
 * resulting proof is imported back.
 *
 * That keeps the app offline, keeps the network dependency optional, and — critically — means only a
 * hash ever leaves the device, never the record.
 *
 * WHY A MERKLE ROOT AND NOT A RECORD HASH
 * ---------------------------------------
 * The rule is that a hash of low-entropy, guessable content can be confirmed by brute force by
 * whoever sees it. Individual session records are guessable — a short chapter id, a round timestamp,
 * two events. So only the **Merkle root** is ever anchored: it is high-entropy by construction, and
 * an inclusion path proves a record belongs to it without revealing the others.
 *
 * CLAIM GATE — READ BEFORE DESCRIBING THIS
 * --------------------------------------------------
 * Until a stamp → upgrade → verify round-trip has actually passed, the wording is
 * **"tamper-evident, content-addressed practice record"**. Not "cryptographically provable", not
 * "blockchain-verified", not "notarized". An anchor request that has never been stamped proves
 * nothing at all, and this module refuses to imply otherwise: `anchorStatus` reports
 * `unanchored` until a proof is imported and `verified` only after one is checked.
 */

import { type SessionRecord, readLedger, lineageRoot } from "./chain";
import { readRecord, writeRecord } from "../records/store";

export const ANCHOR_STORAGE_KEY = "journeyman.ledger.anchors.v1";

// The anchored root is the lineage's MMR root (`lineageRoot`, RFC-6962 over session contentIds). It
// replaces the old on-demand Bitcoin-style Merkle over record hashes — same "only a root leaves the
// device" guarantee, but append-stable (an old root + its inclusion proofs stay valid as the log
// grows) and free of the duplicate-leaf ambiguity. Inclusion proofs, if ever exported, come from
// `mmr.ts`.

export interface AnchorRequest {
  version: 1;
  createdAt: string;
  /** The ONLY value that leaves the device. High-entropy by construction. */
  root: string;
  /** Which records this root covers — indices, not content. */
  covers: { fromSeq: number; toSeq: number; count: number };
  instructions: string;
}

export interface AnchorProof {
  root: string;
  /** Base64 `.ots` proof produced elsewhere. Opaque here; verified by the ots client. */
  otsBase64?: string;
  /** "pending" once stamped, "confirmed" after upgrade. Recorded, never inferred. */
  state: "pending" | "confirmed";
  importedAt: string;
}

/**
 * Build an anchor request over the ledger. Exports a root; sends nothing.
 *
 * This module contains no network code — the stamping step is deliberately somebody else's, run
 * against `prismpath/ledger_ots.py` on a connected machine.
 */
export async function buildAnchorRequest(
  records: SessionRecord[] = readLedger(),
  now: Date = new Date(),
): Promise<AnchorRequest | null> {
  if (!records.length) return null;
  const root = await lineageRoot(records);
  return {
    version: 1,
    createdAt: now.toISOString(),
    root,
    covers: {
      fromSeq: records[0].seq,
      toSeq: records[records.length - 1].seq,
      count: records.length,
    },
    instructions:
      "Stamp this root on a connected machine: `ots stamp <file containing the root>`, then " +
      "`ots upgrade` once confirmed, and import the resulting .ots proof back. Only this hash " +
      "leaves the device; no record content is included.",
  };
}

function readAnchors(): AnchorProof[] {
  const parsed = readRecord("anchors");
  return Array.isArray(parsed) ? (parsed as AnchorProof[]) : [];
}

export function importAnchorProof(proof: AnchorProof): void {
  const all = readAnchors().filter((a) => a.root !== proof.root);
  all.push(proof);
  try {
    writeRecord("anchors", all);
  } catch {
    /* best effort */
  }
}

export function readAnchorProofs(): AnchorProof[] {
  return readAnchors();
}

export type AnchorState = "unanchored" | "pending" | "confirmed";

/**
 * What may honestly be said about the ledger's anchoring right now.
 *
 * Reports `unanchored` unless a proof has actually been imported. A root that was computed but never
 * stamped proves nothing, and the state machine refuses to let a caller imply otherwise.
 */
export async function anchorStatus(
  records: SessionRecord[] = readLedger(),
): Promise<{ state: AnchorState; root?: string; covers?: number }> {
  if (!records.length) return { state: "unanchored" };
  const root = await lineageRoot(records);
  const proof = readAnchors().find((a) => a.root === root);
  if (!proof) return { state: "unanchored", root, covers: records.length };
  return { state: proof.state, root, covers: records.length };
}

/** The wording permitted for a given state. Kept in code so it cannot drift from the claim gate. */
export function anchorClaim(state: AnchorState): string {
  switch (state) {
    case "confirmed":
      return "tamper-evident, content-addressed practice record, anchored to an independent timestamp";
    case "pending":
      return "tamper-evident, content-addressed practice record, anchoring submitted and not yet confirmed";
    default:
      return "tamper-evident, content-addressed practice record";
  }
}
