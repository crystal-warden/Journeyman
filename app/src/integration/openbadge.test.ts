import { describe, it, expect } from "vitest";
import { issueOpenBadgeCredential, verifyOpenBadgeCredential, countersignAsOpenBadge } from "./openbadge";
import { generateSigner, verifyCountersignature } from "../ledger/countersign";
import type { SessionRecord } from "../ledger/chain";

// These are exactly a Countersignature's fields — signer/statement/count/root/lineageId — so the
// credential is a faithful reshaping of the witness attestation into the standard.
const params = {
  signer: "A. Instructor, Rust Bootcamp",
  statement: "I observed this learner complete these sessions.",
  count: 3,
  root: "a1b2c3d4",
  lineageId: "dev-1",
  subjectId: "did:example:learner-42",
};

describe("Open Badges 3.0 / Verifiable Credential", () => {
  it("issues a credential that verifies from the file alone", async () => {
    const signer = await generateSigner();
    const { jwt, credential } = await issueOpenBadgeCredential(signer, params);

    const verdict = await verifyOpenBadgeCredential(jwt);
    expect(verdict.valid).toBe(true);

    // conformant shape
    expect(credential.type).toEqual(["VerifiableCredential", "OpenBadgeCredential"]);
    expect(credential["@context"][0]).toContain("credentials/v2");
    expect(credential["@context"][1]).toContain("ob/v3p0");
    expect(credential.issuer.name).toBe(params.signer);
    expect(credential.issuer.id).toMatch(/^did:jwk:/); // self-contained issuer
    expect(credential.credentialSubject.id).toBe(params.subjectId);
    expect(credential.credentialSubject.achievement.description).toBe(params.statement);
    expect(verdict.credential?.issuer.name).toBe(params.signer);
  });

  it("carries the MMR root as evidence — the tamper-evident provenance", async () => {
    const signer = await generateSigner();
    const { credential } = await issueOpenBadgeCredential(signer, params);
    expect(credential.evidence[0].id).toContain(params.root);
    expect(credential.evidence[0].id).toContain(params.lineageId);
  });

  it("rejects a tampered claim (signature no longer covers it)", async () => {
    const signer = await generateSigner();
    const { jwt } = await issueOpenBadgeCredential(signer, params);
    const [h, p, s] = jwt.split(".");
    // Flip a byte of the payload segment without re-signing.
    const badPayload = (p[10] === "A" ? "B" : "A") + p.slice(1);
    const verdict = await verifyOpenBadgeCredential(`${h}.${badPayload}.${s}`);
    expect(verdict.valid).toBe(false);
    expect(verdict.reason).toContain("signature does not verify");
  });

  it("rejects a tampered signature", async () => {
    const signer = await generateSigner();
    const { jwt } = await issueOpenBadgeCredential(signer, params);
    const [h, p, s] = jwt.split(".");
    const badSig = (s[0] === "A" ? "B" : "A") + s.slice(1);
    expect((await verifyOpenBadgeCredential(`${h}.${p}.${badSig}`)).valid).toBe(false);
  });

  it("rejects a non-JWS string", async () => {
    const verdict = await verifyOpenBadgeCredential("not-a-credential");
    expect(verdict.valid).toBe(false);
    expect(verdict.reason).toContain("not a compact JWS");
  });

  it("bridges the countersign flow: one action yields a valid countersignature AND a verifiable badge", async () => {
    const signer = await generateSigner();
    const records: SessionRecord[] = [0, 1, 2].map((i) => ({
      seq: i,
      started: i,
      ended: i + 1,
      chapterId: `ch${i}`,
      flowHash: "f",
      events: [],
      prevHash: "p",
      hash: "h",
    }));
    const { countersignature, jwt, credential } = await countersignAsOpenBadge(signer, {
      signer: "A. Instructor",
      statement: "observed",
      count: 3,
      lineageId: "dev-x",
      subjectId: "did:example:l",
      records,
    });
    // both verify, and they attest the SAME root
    expect((await verifyCountersignature(countersignature, records)).valid).toBe(true);
    expect((await verifyOpenBadgeCredential(jwt)).valid).toBe(true);
    expect(credential.evidence[0].id).toContain(countersignature.root);
  });
});
