/**
 * Phase 4 — countersignature.
 *
 * The chain proves the record has not changed. It cannot prove the learner did the work, and no
 * amount of cryptography on a device the learner controls ever will. The trades solved this problem
 * long before software existed: **a pilot's logbook is self-reported but countersigned.** An
 * instructor, bootcamp, or guild attests to a range of it, and their signature is what carries
 * weight with a third party.
 *
 * So this does not chase a tamper-proof device. It lets a witness sign a *range* of the chain, and
 * the signature travels with the transcript.
 *
 * WHAT A SIGNATURE HERE MEANS
 * ---------------------------
 * Exactly what the signer says it means, in their own words, recorded in the attestation. Journeyman
 * supplies no vocabulary of levels or grades — it attests, it never adjudicates. A signature is
 * evidence that a named party vouched for a range; the reader decides what that party's word is
 * worth, which is how a logbook has always worked.
 *
 * Signing covers the chain head of the range, so it commits to every record up to that point. Adding
 * a record later does not silently extend an old signature — the head changes, and the signature
 * covers the head it was made over.
 *
 * KEYS ARE NOT MANAGED HERE
 * -------------------------
 * There is no key generation, distribution, or trust store in this module, deliberately. Who counts
 * as a legitimate signer is a product and policy question with no technical answer, and shipping a
 * half-answer would invite people to trust it. This verifies a signature against a public key it is
 * *given*; deciding whether that key belongs to someone worth believing is outside the software.
 */

import { type SessionRecord, readLedger, lineageRoot, localLineageId } from "./chain";
import { DebouncedPersistence } from "../utils/debouncedPersistence";

export const COUNTERSIGN_STORAGE_KEY = "journeyman.ledger.countersigns.v1";

export interface Countersignature {
  version: 1;
  /** Free-text identity as the signer states it. Not validated — see the note on keys. */
  signer: string;
  /** What the signer is attesting, in their words. Journeyman supplies no template. */
  statement: string;
  signedAt: string;
  /** The device lineage this attestation vouches for. */
  lineageId: string;
  /** How many sessions — a PREFIX of that lineage — the signature covers. */
  count: number;
  /**
   * MMR root over those `count` sessions — what the signature actually commits to. Append-stable: it
   * stays valid as the lineage grows (a consistency proof shows the prefix is unchanged), unlike the
   * old linear "chain head at toSeq" which a merge would have invalidated.
   */
  root: string;
  /** Base64 SPKI public key, so a reader can verify without contacting the signer. */
  publicKeyJwk: JsonWebKey;
  /** Base64 ECDSA P-256 signature over the canonical payload. */
  signature: string;
  /**
   * Carried in the artifact for the same reason the transcript carries one: a countersignature is
   * held by the WITNESS, so it has left the learner's device and is outside the reach of any
   * on-device erasure they later perform.
   */
  disclosure: string;
}

export const COUNTERSIGN_DISCLOSURE =
  "This countersignature is held by the signer and has left the learner's device. The learner can " +
  "delete their on-device record at any time; that deletion cannot reach this attestation.";

function deserializeCountersignatures(raw: string): Countersignature[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as Countersignature[]) : [];
  } catch {
    return [];
  }
}

const persistence = new DebouncedPersistence<Countersignature[]>({
  record: "countersignatures",
  debounceMs: 2000,
  initialValue: [],
  deserialize: deserializeCountersignatures,
});

/**
 * Exactly what gets signed. Stable and explicit, so a verifier reconstructs it identically and a
 * reader can see there is nothing hidden inside the signed bytes.
 */
export function countersignPayload(
  c: Omit<Countersignature, "signature" | "publicKeyJwk" | "version" | "disclosure">,
): string {
  return JSON.stringify({
    signer: c.signer,
    statement: c.statement,
    signedAt: c.signedAt,
    lineageId: c.lineageId,
    count: c.count,
    root: c.root,
  });
}

function b64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function unb64(text: string): ArrayBuffer {
  return Uint8Array.from(atob(text), (ch) => ch.charCodeAt(0)).buffer;
}

/**
 * Whatever makes a signature: its public key, and a function that signs bytes as ECDSA P-256 over SHA-256 and
 * returns IEEE P1363 r||s (64 bytes), the form WebCrypto produces and JOSE ES256 expects. The app's own witness key
 * is held by the backend (witnessKey.ts), so the private half is never a key object in the webview; tests sign with
 * a WebCrypto key in memory (`cryptoKeySigner`).
 */
export interface Signer {
  /** The public key as WebCrypto exports it (`exportKey("jwk", …)`): kty, crv, x, y. */
  publicKeyJwk: JsonWebKey;
  sign(message: Uint8Array<ArrayBuffer>): Promise<Uint8Array>;
}

/** Generate a signing keypair, in memory only. Provided for testing and for verifiers' fixtures. */
export async function generateSignerKey(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
}

/** A signer over a WebCrypto key pair held in memory, which is never stored. */
export async function cryptoKeySigner(keys: CryptoKeyPair): Promise<Signer> {
  return {
    publicKeyJwk: await crypto.subtle.exportKey("jwk", keys.publicKey),
    sign: async (message) =>
      new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, message)),
  };
}

/** A fresh signer with a new in-memory key: `cryptoKeySigner(await generateSignerKey())`. */
export async function generateSigner(): Promise<Signer> {
  return cryptoKeySigner(await generateSignerKey());
}

export async function countersign(
  signer: Signer,
  params: {
    signer: string;
    statement: string;
    /** Sessions covered: a prefix of the lineage (the first `count`). */
    count: number;
    /** The lineage attested; defaults to this device's. */
    lineageId?: string;
    records?: SessionRecord[];
    now?: Date;
  },
): Promise<Countersignature> {
  const records = params.records ?? readLedger();
  const unsigned = {
    signer: params.signer,
    statement: params.statement,
    signedAt: (params.now ?? new Date()).toISOString(),
    lineageId: params.lineageId ?? localLineageId(),
    count: params.count,
    root: await lineageRoot(records.slice(0, params.count)),
  };
  const sig = await signer.sign(new TextEncoder().encode(countersignPayload(unsigned)));
  return {
    version: 1,
    ...unsigned,
    publicKeyJwk: signer.publicKeyJwk,
    signature: b64(sig),
    disclosure: COUNTERSIGN_DISCLOSURE,
  };
}

export interface CountersignVerdict {
  valid: boolean;
  reason?: string;
}

/**
 * Whether the countersignature's signature is authentic for its own payload, by the key it carries. Half of
 * `verifyCountersignature`: the record v2 verifier (recordV2.ts) checks the root separately, by the sessions
 * or by a consistency proof, because a shared record may leave covered sessions out.
 */
export async function countersignatureSignatureHolds(c: Countersignature): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("jwk", c.publicKeyJwk, { name: "ECDSA", namedCurve: "P-256" }, true, [
      "verify",
    ]);
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      unb64(c.signature),
      new TextEncoder().encode(
        countersignPayload({
          signer: c.signer,
          statement: c.statement,
          signedAt: c.signedAt,
          lineageId: c.lineageId,
          count: c.count,
          root: c.root,
        }),
      ),
    );
  } catch {
    return false;
  }
}

/**
 * Verify a countersignature against the records it claims to cover.
 *
 * TWO checks, and both matter:
 *
 *  1. the signature is authentic for the payload;
 *  2. the covered sessions still reproduce the committed MMR root, recomputed FRESH from content.
 *
 * (2) is the whole game. The root is `mth` over the covered sessions' contentIds, each recomputed
 * from content — so rewriting ANY covered session (even one that kept a matching `contentId` field)
 * changes the root and fails here. That forgery — a valid signature vouching for altered history —
 * once needed a separate chain-verify to catch; the content-addressed root now folds it in. A
 * signature over a root means the exact sessions behind that root, or nothing.
 */
export async function verifyCountersignature(
  c: Countersignature,
  records: SessionRecord[] = readLedger(),
): Promise<CountersignVerdict> {
  try {
    const key = await crypto.subtle.importKey("jwk", c.publicKeyJwk, { name: "ECDSA", namedCurve: "P-256" }, true, [
      "verify",
    ]);
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      unb64(c.signature),
      new TextEncoder().encode(
        countersignPayload({
          signer: c.signer,
          statement: c.statement,
          signedAt: c.signedAt,
          lineageId: c.lineageId,
          count: c.count,
          root: c.root,
        }),
      ),
    );
    if (!ok)
      return {
        valid: false,
        reason: "signature does not verify for this payload",
      };

    // The covered sessions must still reproduce the committed MMR root, recomputed FRESH from content
    // (`lineageRoot`). Tampering ANY covered session — even one that kept a matching `contentId`
    // field — changes its recomputed contentId and thus the root, and fails here. This single check
    // subsumes the old head-match AND chain-verify checks: the root over contentIds commits every
    // covered session's content, so "a signed head over a broken history" cannot slip through.
    if (records.length < c.count) {
      return {
        valid: false,
        reason: `only ${records.length} sessions are shown but the signature covers ${c.count}`,
      };
    }
    const recomputed = await lineageRoot(records.slice(0, c.count));
    if (recomputed !== c.root) {
      return {
        valid: false,
        reason: "the covered sessions changed after signing — the committed root no longer matches",
      };
    }
    return { valid: true };
  } catch (e) {
    return { valid: false, reason: `verification failed: ${String(e)}` };
  }
}

export function storeCountersignature(c: Countersignature): void {
  persistence.update((all) => [...all, c]);
}

export function readCountersignatures(): Countersignature[] {
  return persistence.get();
}

/** Clear all stored countersignatures. */
export function clearCountersignatures(): void {
  persistence.clear();
}
