import { describe, expect, it } from "vitest";
import type { SessionRecord } from "./chain";
import { lineageRoot } from "./chain";
import {
  countersign,
  countersignatureSignatureHolds,
  cryptoKeySigner,
  generateSignerKey,
  verifyCountersignature,
  type Countersignature,
  type Signer,
} from "./countersign";
import { issueOpenBadgeCredential, verifyOpenBadgeCredential } from "../integration/openbadge";
import { importCountersignature, COUNTERSIGNATURE_FORMAT } from "./witness";
import { keyFingerprint, witnessKey } from "./witnessKey";
import signed from "./__fixtures__/signed_records.json";
import fixture from "./__fixtures__/witness_signed.json";

/**
 * The backend's witness signer (src-tauri/src/ledger/witness_key.rs) against the webview's verifiers, which did not
 * change when the key moved there. The fixture is that signer's output from a test seed (`cargo test --lib
 * write_witness_fixture -- --ignored`), and the Rust suite re-signs it byte for byte: a countersignature and an Open
 * Badge over the countersigning scene of witness.test.ts.
 */
const records = signed.records as SessionRecord[];
const LINEAGE = records[0].lineageId!;
const NOW = new Date("2026-10-13T12:00:00Z");
const cs = fixture.countersignature as Countersignature;
const scene = {
  signer: cs.signer,
  statement: cs.statement,
  count: cs.count,
  lineageId: LINEAGE,
  records,
  now: NOW,
};

function unb64(text: string): Uint8Array {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/**
 * The Rust signer, replayed: its public key, and for each message the fixture holds, the signature it made. A message
 * the webview signs that is not exactly one of those bytes is refused, so a passing test means the webview asks the
 * backend to sign the same bytes the Rust test signed.
 */
function rustSigner(): Signer {
  const [input, sig] = [
    fixture.openBadge.slice(0, fixture.openBadge.lastIndexOf(".")),
    fixture.openBadge.split(".")[2],
  ];
  const payload = JSON.stringify({
    signer: cs.signer,
    statement: cs.statement,
    signedAt: cs.signedAt,
    lineageId: cs.lineageId,
    count: cs.count,
    root: cs.root,
  });
  const made = new Map([
    [payload, unb64(cs.signature)],
    [input, unb64(sig)],
  ]);
  return {
    publicKeyJwk: fixture.publicKeyJwk,
    sign: async (message) => {
      const text = new TextDecoder().decode(message);
      const out = made.get(text);
      if (!out) throw new Error(`the Rust signer did not sign ${text.slice(0, 60)}`);
      return out;
    },
  };
}

describe("the backend's witness signatures, read by the webview's verifiers", () => {
  it("the fixture's root is the shared signed record's", async () => {
    expect(cs.lineageId).toBe(LINEAGE);
    expect(cs.root).toBe(await lineageRoot(records));
  });

  it("are 64-byte r||s that WebCrypto verifies over the payload, by the JWK the countersignature carries", async () => {
    expect(unb64(cs.signature).length).toBe(64);
    expect(await countersignatureSignatureHolds(cs)).toBe(true);
    expect((await verifyCountersignature(cs, records)).valid).toBe(true);
    expect((await verifyCountersignature({ ...cs, statement: "something else" }, records)).valid).toBe(false);
  });

  it("countersign() with the Rust signer makes exactly the fixture's countersignature", async () => {
    const made = await countersign(rustSigner(), scene);
    expect(made).toEqual(cs);
  });

  it("issueOpenBadgeCredential() with the Rust signer makes exactly the fixture's badge, and it verifies", async () => {
    const { jwt } = await issueOpenBadgeCredential(rustSigner(), {
      ...scene,
      root: cs.root,
      credentialId: fixture.scene.credentialId,
      achievementId: fixture.scene.achievementId,
    });
    expect(jwt).toBe(fixture.openBadge);
    const verdict = await verifyOpenBadgeCredential(jwt);
    expect(verdict.valid).toBe(true);
    expect(verdict.credential?.evidence[0].id.endsWith(`:root:${cs.root}`)).toBe(true);
    const [h, p, s] = jwt.split(".");
    const forged = `${h}.${p.slice(0, -2)}AA.${s}`;
    expect((await verifyOpenBadgeCredential(forged)).valid).toBe(false);
  });

  it("a learner keeps the Rust-signed countersignature file", async () => {
    const file = { format: COUNTERSIGNATURE_FORMAT, countersignature: cs, openBadge: fixture.openBadge };
    const imported = await importCountersignature(JSON.stringify(file), { [LINEAGE]: structuredClone(records) });
    expect(imported.ok).toBe(true);
  });

  it("the JWK has WebCrypto's shape, and its fingerprint is that of WebCrypto's raw export", async () => {
    const jwk = fixture.publicKeyJwk;
    expect(Object.keys(jwk).sort()).toEqual(["crv", "ext", "key_ops", "kty", "x", "y"]);
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
    const raw = new Uint8Array(await crypto.subtle.exportKey("raw", key));
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", raw)).slice(0, 4);
    expect(await keyFingerprint(jwk)).toBe([...digest].map((b) => b.toString(16).padStart(2, "0")).join(""));
  });

  it("a WebCrypto key's export has the same keys, so old and new countersignatures look alike", async () => {
    const signer = await cryptoKeySigner(await generateSignerKey());
    expect(Object.keys(signer.publicKeyJwk).sort()).toEqual(Object.keys(fixture.publicKeyJwk).sort());
  });

  it("with no backend, the witness key is a session key in memory, the same one each time", async () => {
    const a = await witnessKey();
    const b = await witnessKey();
    expect(a.persistent).toBe(false);
    expect(a.signer).toBe(b.signer);
  });
});
