import { describe, expect, it } from "vitest";
import { hashRecord, verifyChain, type SessionRecord } from "./chain";
import { describeSignatures, deviceKeysOf, verifyDeviceSignatures } from "./deviceSignature";
import { buildTranscript, verifyTranscript } from "./transcript";
import fixture from "./__fixtures__/signed_records.json";

/**
 * The fixture is a three-session lineage signed by one Ed25519 test key (its seed is in the file,
 * so the Rust ledger re-signs the same records and must produce these exact bytes: Ed25519 is
 * deterministic). Session 1 carries no signature, as a record from before device keys does. Both
 * verifiers read this file; if either stops agreeing with it, a record signed on one side stops
 * verifying on the other.
 */
const signed = fixture.records as SessionRecord[];

function rehashed(records: SessionRecord[], at: number, change: (r: SessionRecord) => void): Promise<SessionRecord[]> {
  // A forger who rewrites a record and redoes every later link: the chain is self-consistent again.
  const copy = structuredClone(records);
  change(copy[at]);
  return (async () => {
    for (let i = at; i < copy.length; i++) {
      if (i > at) copy[i].prevHash = copy[i - 1].hash;
      copy[i].hash = await hashRecord(copy[i]);
    }
    return copy;
  })();
}

describe("device signatures", () => {
  it("the fixture is a valid chain whose signed records verify against the one device key", async () => {
    expect((await verifyChain(signed)).valid).toBe(true);
    expect(await verifyDeviceSignatures(signed)).toEqual({ signed: 2, valid: 2, unsigned: 1, invalidAt: [] });
    expect(deviceKeysOf(signed)).toEqual([fixture.publicKey]);
  });

  it("GATE: a record rewritten and re-hashed passes the chain and fails its signature", async () => {
    const forged = await rehashed(signed, 0, (r) => {
      r.ended += 3_600_000;
    });
    expect((await verifyChain(forged)).valid).toBe(true);
    // Every signed record after it fails too: re-linking changed their hashes, and the forger
    // cannot re-sign without the device key. Record 1 is unsigned, so it is not judged.
    expect((await verifyDeviceSignatures(forged)).invalidAt).toEqual([0, 2]);
  });

  it("a signature moved to another record, or from another key, does not verify", async () => {
    const swapped = structuredClone(signed);
    swapped[2].deviceSig = signed[0].deviceSig;
    expect((await verifyDeviceSignatures(swapped)).invalidAt).toEqual([2]);

    const other = structuredClone(signed);
    other[0].deviceKey = "0".repeat(64);
    expect((await verifyDeviceSignatures(other)).invalidAt).toEqual([0]);
  });

  it("a damaged key or signature is invalid, not an error", async () => {
    const damaged = structuredClone(signed);
    damaged[0].deviceSig = "zz" + damaged[0].deviceSig!.slice(2);
    damaged[2].deviceKey = damaged[2].deviceKey!.slice(0, 10);
    expect((await verifyDeviceSignatures(damaged)).invalidAt).toEqual([0, 2]);
  });

  it("says exactly what was checked, and never calls an unsigned record verified", async () => {
    const report = await verifyDeviceSignatures(signed);
    const sentence = describeSignatures(report, deviceKeysOf(signed));
    expect(sentence).toContain("2 of 2 signed session(s) verify against device key " + fixture.publicKey.slice(0, 8));
    expect(sentence).toContain("1 session(s) were recorded before device keys existed");

    const none = signed.map((r) => ({ ...r, deviceKey: undefined, deviceSig: undefined }));
    expect(describeSignatures(await verifyDeviceSignatures(none), [])).toMatch(
      /^No session carries a device signature/,
    );
    expect(
      describeSignatures({ signed: 1, valid: 0, unsigned: 0, invalidAt: [], unavailable: "no Ed25519" }, ["ab"]),
    ).toContain("could not be checked");
  });
});

describe("the transcript verifier reads the signatures", () => {
  it("reports who signed a valid transcript", async () => {
    const verdict = await verifyTranscript(buildTranscript(signed));
    expect(verdict.valid).toBe(true);
    expect(verdict.signatures).toEqual({ signed: 2, valid: 2, unsigned: 1, invalidAt: [] });
    expect(verdict.deviceKeys).toEqual([fixture.publicKey]);
  });

  it("GATE: refuses a transcript whose chain was re-linked around a rewritten record", async () => {
    // The summary is rebuilt from the forged records, so the old summary checks pass too; only the
    // signature knows the session was not the one the device wrote.
    const forged = await rehashed(signed, 2, (r) => {
      r.events.push({ kind: "compile_ok", t: r.ended, detail: "test", source: "observed" });
    });
    const verdict = await verifyTranscript(buildTranscript(forged));
    expect(verdict.valid).toBe(false);
    expect(verdict.brokenAt).toBe(2);
    expect(verdict.reason).toContain("device signature does not verify");
  });
});

describe("Secure Enclave device keys (ECDSA P-256)", () => {
  // The same sessions, two signed by a P-256 test key; the Rust ledger re-signs them and requires these bytes.
  it("verify, and a moved signature or a forged record fails", async () => {
    const { default: p256 } = await import("./__fixtures__/p256_records.json");
    const records = p256.records as SessionRecord[];
    expect(await verifyDeviceSignatures(records)).toEqual({ signed: 2, valid: 2, unsigned: 1, invalidAt: [] });
    expect(deviceKeysOf(records)).toEqual([p256.publicKey]);

    const moved = structuredClone(records);
    moved[0].deviceSig = moved[2].deviceSig;
    expect((await verifyDeviceSignatures(moved)).invalidAt).toEqual([0]);

    const forged = await rehashed(records, 0, (r) => (r.events[0].detail = "forged"));
    expect((await verifyDeviceSignatures(forged)).invalidAt).toContain(0);
    expect((await verifyTranscript(buildTranscript(forged))).reason).toContain(
      "was changed after its device signed it",
    );
  });
});
