/**
 * Checking the device signatures a record carries (src-tauri/src/ledger/device_key.rs is the signer).
 *
 * The chain check in chain.ts catches a record whose content no longer matches its hash. It cannot
 * catch a forger who rewrites a record, recomputes its hash and re-links every later record: that
 * chain is self-consistent again. The device signature is over the hash, by a key the forger did
 * not hold when the record was written, so a re-hashed record fails here even though the chain
 * passes. A verifier that reads only the chain would call such a transcript valid; this module is
 * what lets `verifyTranscript` refuse it.
 *
 * What a valid signature means, and no more: the key named beside the record signed that hash. On
 * a learner's own machine the key is a file they can read (device_key.rs), so it identifies the
 * device, it does not prove the learner could not have signed. The report says who signed; the
 * reader decides what that is worth.
 *
 * A record from before device keys existed carries no signature and is counted, not failed, as the
 * backend's report does: an honest verdict names the unsigned records rather than hiding them in
 * a pass or inflating them into a failure.
 */

import type { SessionRecord } from "./chain";
import { fromHex } from "../utils/encoding";

/** The same shape as device_key.rs `SignatureReport`, so the two verifiers can be compared. */
export interface SignatureReport {
  signed: number;
  valid: number;
  unsigned: number;
  /** Positions of records whose signature does not match their hash and key. */
  invalidAt: number[];
  /**
   * Set when this runtime cannot check Ed25519 signatures at all (an older WebKit). The signed
   * records are then neither valid nor invalid, and a verdict must say "not checked" rather than
   * either; counted in `signed` only.
   */
  unavailable?: string;
}

/**
 * Whether `sig` is `key`'s signature over the record's hash (its hex text, as the backend signs it). Two kinds of
 * key, told apart by length as device_key.rs does: a 32-byte Ed25519 file key, or a 65-byte uncompressed ECDSA
 * P-256 key held in a Mac's Secure Enclave, whose signature is raw r||s over SHA-256 of the hash text.
 */
async function signatureHolds(hash: string, key: string, sig: string): Promise<boolean> {
  const sigBytes = fromHex(sig, 64);
  if (!sigBytes) return false;
  const message = new TextEncoder().encode(hash);
  const p256 = key.length === 130 ? fromHex(key, 65) : null;
  if (p256) {
    const publicKey = await crypto.subtle.importKey("raw", p256, { name: "ECDSA", namedCurve: "P-256" }, false, [
      "verify",
    ]);
    return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, publicKey, sigBytes, message);
  }
  const keyBytes = fromHex(key, 32);
  if (!keyBytes) return false;
  const publicKey = await crypto.subtle.importKey("raw", keyBytes, { name: "Ed25519" }, false, ["verify"]);
  return crypto.subtle.verify("Ed25519", publicKey, sigBytes, message);
}

/** Whether this runtime's WebCrypto knows Ed25519; the one failure that is not the record's fault. */
async function ed25519Available(): Promise<string | null> {
  try {
    await crypto.subtle.importKey("raw", new Uint8Array(32), { name: "Ed25519" }, false, ["verify"]);
    return null;
  } catch (e) {
    return `this runtime cannot check Ed25519 signatures (${String(e)})`;
  }
}

/** Check every record's device signature. The hash itself is `verifyChain`'s to check; this checks who signed it. */
export async function verifyDeviceSignatures(records: SessionRecord[]): Promise<SignatureReport> {
  const report: SignatureReport = { signed: 0, valid: 0, unsigned: 0, invalidAt: [] };
  for (const [i, r] of records.entries()) {
    if (!r.deviceKey || !r.deviceSig) {
      report.unsigned += 1;
      continue;
    }
    report.signed += 1;
    if (report.unavailable) continue;
    try {
      if (await signatureHolds(r.hash, r.deviceKey, r.deviceSig)) report.valid += 1;
      else report.invalidAt.push(i);
    } catch {
      // A damaged key or signature rejects inside `importKey`/`verify` too; only a runtime without
      // Ed25519 is excused, and then no record is judged.
      const missing = r.deviceKey.length === 64 ? await ed25519Available() : null;
      if (missing) report.unavailable = missing;
      else report.invalidAt.push(i);
    }
  }
  return report;
}

/** The distinct device keys that signed these records, in order of first appearance. */
export function deviceKeysOf(records: SessionRecord[]): string[] {
  const keys: string[] = [];
  for (const r of records) {
    if (r.deviceKey && r.deviceSig && !keys.includes(r.deviceKey)) keys.push(r.deviceKey);
  }
  return keys;
}

/** A key as a reader names it aloud: its first eight hex characters. */
export function shortKey(key: string): string {
  return key.slice(0, 8);
}

/**
 * One sentence on the signatures, for a verdict or a report. It says exactly what was checked:
 * how many records each device key signed, how many carry no signature, and when nothing could
 * be checked. Never "verified" for a record that was merely present.
 */
export function describeSignatures(report: SignatureReport, keys: string[]): string {
  if (report.signed === 0) {
    return "No session carries a device signature (recorded before Journeyman signed its records).";
  }
  if (report.unavailable) {
    return `${report.signed} session(s) carry a device signature that could not be checked here: ${report.unavailable}.`;
  }
  const who =
    keys.length === 1
      ? `device key ${shortKey(keys[0])}`
      : `${keys.length} device keys (${keys.map(shortKey).join(", ")})`;
  const parts = [`${report.valid} of ${report.signed} signed session(s) verify against ${who}`];
  if (report.invalidAt.length)
    parts.push(`${report.invalidAt.length} do not verify (at ${report.invalidAt.join(", ")})`);
  if (report.unsigned)
    parts.push(`${report.unsigned} session(s) were recorded before device keys existed and carry none`);
  return parts.join("; ") + ".";
}
