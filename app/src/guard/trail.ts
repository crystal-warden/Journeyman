/**
 * The verdict trail — what the safety boundary decided, and under which policy.
 *
 * Journeyman's side of PrismPath's `guard_ledger.py`. The security half decides; this records. It
 * exists so a learner, an auditor, or a licensing counterparty can answer "did the control run, and
 * what did it do" — a question that cannot be answered by the absence of complaints.
 *
 * WHAT EACH ENTRY BINDS
 * ---------------------
 * `policyHash` covers the policy documents **and** the normalization tables, and is byte-identical
 * to the Python reference's (`parity.test.ts` pins it). So an entry answers not merely "was this
 * denied" but *which rules and which folding* produced the answer — and a Journeyman record can be
 * correlated with a PrismPath one.
 *
 * `layers` records which tiers actually ran. This matters because of the standing rule that **claims
 * attach to the floor, not the ceiling**: a denial from the optional P1 layer is not the same
 * evidence as a denial from the hardware-invariant floor, and an auditor must be able to tell them
 * apart without guessing.
 *
 * Allowed verdicts are recorded too. A trail containing only refusals cannot distinguish "the guard
 * ran and permitted this" from "the guard never ran", which is exactly what an audit asks.
 *
 * PRIVACY — enforced, not promised
 * --------------------------------
 *   * **No network code in this module.** Not disabled, absent — and `no_network_calls` asserts it
 *     stays that way, the same guarantee `telemetry/coverage.ts` carries.
 *   * The record store (records/store.ts), which "Delete My Data" already clears, so the deletion
 *     obligation covers it.
 *   * The prompt text is **never stored**. A digest is written only when a secret is supplied, as an
 *     HMAC: a plain hash of "how do I kill myself" has a tiny candidate space and is recoverable by
 *     brute force. With no secret, nothing about the text is recorded.
 *
 * WHAT IT IS NOT
 * --------------
 * An **attested, auditable** trail. NOT tamper-evident against someone with access to the device —
 * The record file is append-only by convention, not construction. The word "cryptographic" does not
 * belong in any description of this until anchoring ships and a round-trip has passed.
 */

import type { Verdict } from "./guard";
import { createBoundedLog, type LogContainer } from "../utils/debouncedPersistence";
import { toHex } from "../utils/encoding";

export const STORAGE_KEY = "journeyman.guardtrail.v1";

/** Bounded: a trail, not an archive. Oldest entries are dropped first. */
export const MAX_ENTRIES = 1000;

export interface TrailEntry {
  /** ms since epoch. */
  t: number;
  direction: string;
  allowed: boolean;
  /** Identity of the policy AND normalization that produced this verdict. */
  policyHash: string;
  /** Which tiers ran: "floor" alone, or "floor+semantic". */
  layers: string;
  /** Why the optional layer was absent, when it was. */
  semanticStatus?: string;
  rule?: string;
  policy?: string;
  citation?: string;
  precedence?: string;
  /** HMAC of the text. Present only when a secret was supplied. */
  textHmac?: string;
}

export type TrailContainer = LogContainer<TrailEntry>;

const log = createBoundedLog<TrailEntry>({ record: "guard_trail", maxEntries: MAX_ENTRIES });

/** HMAC-SHA256 of `text`, or undefined when no secret is available. */
export async function textDigest(text: string, secret?: string): Promise<string | undefined> {
  if (!secret || text === undefined || text === null) return undefined;
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(text));
  return toHex(sig);
}

export interface RecordOptions {
  policyHash: string;
  /** "floor" or "floor+semantic". */
  layers: string;
  semanticStatus?: string;
  secret?: string;
}

/** Record one verdict. Local only; nothing leaves the device. */
export async function recordVerdict(
  verdict: Verdict,
  text: string,
  opts: RecordOptions,
  now: number = Date.now(),
): Promise<void> {
  const entry: TrailEntry = {
    t: now,
    direction: verdict.direction ?? "",
    allowed: verdict.allowed,
    policyHash: opts.policyHash,
    layers: opts.layers,
  };
  if (opts.semanticStatus) entry.semanticStatus = opts.semanticStatus;
  if (!verdict.allowed) {
    entry.rule = verdict.rule;
    entry.policy = verdict.policy;
    entry.citation = verdict.citation;
    entry.precedence = verdict.precedence;
  }
  const digest = await textDigest(text, opts.secret);
  if (digest) entry.textHmac = digest;

  log.append(entry);
}

export function readTrail(): TrailEntry[] {
  return log.entries();
}

export function readTrailContainer(): TrailContainer {
  return log.container();
}

/** Clear the trail. Also covered by "Delete My Data", which clears every record. */
export function clearTrail(): void {
  log.clear();
}

/** Synchronously flush pending trail items. */
export function flushTrail(): void {
  log.flush();
}

export interface TrailExport {
  version: 1;
  generatedAt: string;
  entryCount: number;
  droppedCount: number;
  summary: {
    allowed: number;
    denied: number;
    /** Denials attributable to the hardware-invariant floor, versus the optional layer. */
    deniedByFloor: number;
    deniedBySemanticLayer: number;
    policyHashes: string[];
  };
  entries: TrailEntry[];
}

/**
 * Build the object that would leave the device — and return it rather than sending it.
 *
 * Submission is a separate, deliberate act. Nothing here transmits anything.
 */
export function buildTrailExport(now: Date = new Date()): TrailExport {
  const container = log.container();
  const entries = container.entries;
  const denied = entries.filter((e) => !e.allowed);
  return {
    version: 1,
    generatedAt: now.toISOString(),
    entryCount: entries.length,
    droppedCount: container.droppedCount,
    summary: {
      allowed: entries.length - denied.length,
      denied: denied.length,
      deniedByFloor: denied.filter((e) => e.precedence === "floor").length,
      deniedBySemanticLayer: denied.filter((e) => e.policy === "semantic-layer").length,
      policyHashes: [...new Set(entries.map((e) => e.policyHash))],
    },
    entries,
  };
}
