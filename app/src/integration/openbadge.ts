/**
 * Countersignature → Open Badges 3.0 / W3C Verifiable Credential (prototype interop seam).
 *
 * Open Badges 3.0 and 1EdTech's Comprehensive Learner Record 2.0 are BOTH W3C Verifiable Credentials
 * now: issuer-signed, offline-verifiable claims about a subject. Journeyman's countersignature is
 * substantively already that — a named witness signs a claim (ECDSA P-256, offline-verifiable against
 * an embedded public key). This module reshapes it into the standard so an LMS or a credential wallet
 * can verify it with tools it already has.
 *
 * SECURING: VC-JOSE-COSE (the credential as a compact JWS, `alg: ES256`), not a Data Integrity proof.
 * That is a deliberate, standards-blessed choice: a Data Integrity proof requires RDF canonicalization
 * of the JSON-LD (a heavy JSON-LD processor); VC-JOSE-COSE signs the credential bytes directly, and
 * an ECDSA P-256 signature as IEEE P1363 r‖s (what WebCrypto produces, and what the backend's witness key returns,
 * ledger/witnessKey.ts) is ALREADY what JOSE ES256 expects — so the same signer that powers `countersign` produces a
 * genuinely verifiable credential with no new dependency.
 *
 * The issuer id is a `did:jwk` derived from the signer's own key, so the credential is self-contained:
 * a verifier needs nothing but the file. The learner (subject) id is SUPPLIED by the integration (an
 * LMS account, a wallet DID), never fabricated here — the same posture as `xapi.ts`.
 *
 * PROTOTYPE SCOPE: the credential SHAPE and the JWS securing are conformant and it round-trips through
 * this verifier; a production pass would pin the exact OB 3.0 context version and run the credential
 * through 1EdTech's conformance validator. The crypto and the mapping — the hard parts — are real.
 */

import { countersign, type Countersignature, type Signer } from "../ledger/countersign";
import type { SessionRecord } from "../ledger/chain";
import { b64urlDecode, b64urlEncode } from "../utils/encoding";

const OB_CONTEXT = [
  "https://www.w3.org/ns/credentials/v2",
  "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
];

export interface OpenBadgeCredential {
  "@context": string[];
  id: string;
  type: string[];
  issuer: { id: string; type: ["Profile"]; name: string };
  validFrom: string;
  name: string;
  credentialSubject: {
    type: ["AchievementSubject"];
    id?: string;
    achievement: {
      id: string;
      type: ["Achievement"];
      name: string;
      description: string;
      criteria: { narrative: string };
    };
  };
  /** Journeyman's ledger provenance — the MMR root the witness actually attested. */
  evidence: {
    type: ["Evidence"];
    id: string;
    name: string;
    description: string;
  }[];
}

export interface OpenBadgeParams {
  /** The witness, as they state it. Becomes the credential issuer's name. */
  signer: string;
  /** What the witness attests, in their words. Becomes the achievement description/criteria. */
  statement: string;
  /** Sessions covered (the countersignature's prefix length) — recorded as evidence. */
  count: number;
  /** The MMR root the countersignature commits to — the tamper-evident provenance. */
  root: string;
  /** The device lineage attested. */
  lineageId: string;
  /** The learner/recipient id (a DID, mailto:, or URN), supplied by the integration. Never invented. */
  subjectId?: string;
  now?: Date;
  /** Deterministic ids for testing; random UUIDs otherwise. */
  credentialId?: string;
  achievementId?: string;
}

// ---------------------------------------------------------------- base64url + JWK helpers

function b64urlStr(text: string): string {
  return b64urlEncode(new TextEncoder().encode(text));
}
function unb64urlStr(s: string): string {
  return new TextDecoder().decode(b64urlDecode(s));
}

/** The minimal public JWK (kty/crv/x/y) — what a did:jwk and the JWS header carry. */
function publicJwkMinimal(jwk: JsonWebKey): JsonWebKey {
  return { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y };
}
function didJwk(pub: JsonWebKey): string {
  return `did:jwk:${b64urlStr(JSON.stringify(publicJwkMinimal(pub)))}`;
}
function uuid(): string {
  return `urn:uuid:${crypto.randomUUID()}`;
}

// ---------------------------------------------------------------- build + issue + verify

/** The unsigned OpenBadgeCredential object mapped from a countersignature's fields. */
export function buildOpenBadgeCredential(issuerId: string, params: OpenBadgeParams): OpenBadgeCredential {
  const now = (params.now ?? new Date()).toISOString();
  return {
    "@context": OB_CONTEXT,
    id: params.credentialId ?? uuid(),
    type: ["VerifiableCredential", "OpenBadgeCredential"],
    issuer: { id: issuerId, type: ["Profile"], name: params.signer },
    validFrom: now,
    name: "Journeyman practice attestation",
    credentialSubject: {
      type: ["AchievementSubject"],
      ...(params.subjectId ? { id: params.subjectId } : {}),
      achievement: {
        id: params.achievementId ?? uuid(),
        type: ["Achievement"],
        name: "Observed practice",
        description: params.statement,
        criteria: { narrative: params.statement },
      },
    },
    evidence: [
      {
        type: ["Evidence"],
        id: `urn:journeyman:lineage:${params.lineageId}:root:${params.root}`,
        name: "Journeyman ledger commitment",
        description: `A witness attested the first ${params.count} session(s) of this lineage; the MMR root above commits their exact content.`,
      },
    ],
  };
}

/**
 * Issue a verifiable Open Badges 3.0 credential (VC-JOSE-COSE / compact JWS, ES256) from the same
 * inputs a countersignature is made from. Returns the compact JWS string and the credential object.
 */
export async function issueOpenBadgeCredential(
  signer: Signer,
  params: OpenBadgeParams,
): Promise<{ jwt: string; credential: OpenBadgeCredential }> {
  const pubJwk = signer.publicKeyJwk;
  const issuerId = didJwk(pubJwk);
  const credential = buildOpenBadgeCredential(issuerId, params);

  const header = {
    alg: "ES256",
    typ: "vc+jwt",
    kid: `${issuerId}#0`,
    jwk: publicJwkMinimal(pubJwk), // self-contained: the verifier needs only the file
  };
  const signingInput = `${b64urlStr(JSON.stringify(header))}.${b64urlStr(JSON.stringify(credential))}`;
  const sig = await signer.sign(new TextEncoder().encode(signingInput));
  const jwt = `${signingInput}.${b64urlEncode(sig)}`;
  return { jwt, credential };
}

/**
 * The bridge into the countersign flow: one witness action produces BOTH Journeyman's native
 * countersignature (for the ledger/transcript) and an Open Badges 3.0 credential (for an LMS or a
 * wallet), from the same key and the same attested prefix — so the credential's root/count are the
 * countersignature's, guaranteed consistent.
 */
export async function countersignAsOpenBadge(
  signer: Signer,
  params: {
    signer: string;
    statement: string;
    count: number;
    lineageId?: string;
    subjectId?: string;
    records?: SessionRecord[];
    now?: Date;
  },
): Promise<{
  countersignature: Countersignature;
  jwt: string;
  credential: OpenBadgeCredential;
}> {
  const cs = await countersign(signer, {
    signer: params.signer,
    statement: params.statement,
    count: params.count,
    lineageId: params.lineageId,
    records: params.records,
    now: params.now,
  });
  const { jwt, credential } = await issueOpenBadgeCredential(signer, {
    signer: params.signer,
    statement: params.statement,
    count: cs.count,
    root: cs.root,
    lineageId: cs.lineageId,
    subjectId: params.subjectId,
    now: params.now,
  });
  return { countersignature: cs, jwt, credential };
}

export interface OpenBadgeVerdict {
  valid: boolean;
  reason?: string;
  credential?: OpenBadgeCredential;
}

/**
 * Verify an Open Badges 3.0 VC-JWT from the file alone: the ES256 signature over the credential, using
 * the public key the JWS header carries. Confirms authenticity + integrity; deciding whether the
 * issuer key belongs to someone worth believing is, as with the countersignature, outside the software.
 */
export async function verifyOpenBadgeCredential(jwt: string): Promise<OpenBadgeVerdict> {
  try {
    const [h, p, s] = jwt.split(".");
    if (!h || !p || !s) return { valid: false, reason: "not a compact JWS" };
    const header = JSON.parse(unb64urlStr(h)) as { alg?: string; jwk?: JsonWebKey };
    if (header.alg !== "ES256") return { valid: false, reason: `unsupported alg ${header.alg}` };
    if (!header.jwk) return { valid: false, reason: "no verification key in the header" };

    const key = await crypto.subtle.importKey("jwk", header.jwk, { name: "ECDSA", namedCurve: "P-256" }, true, [
      "verify",
    ]);
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      b64urlDecode(s),
      new TextEncoder().encode(`${h}.${p}`),
    );
    if (!ok) return { valid: false, reason: "signature does not verify" };
    return { valid: true, credential: JSON.parse(unb64urlStr(p)) as OpenBadgeCredential };
  } catch (e) {
    return { valid: false, reason: `could not read the credential: ${String(e)}` };
  }
}
