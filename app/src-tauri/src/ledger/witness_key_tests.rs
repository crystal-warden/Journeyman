//! The witness key's file and its signatures. The shared fixture `src/ledger/__fixtures__/witness_signed.json` holds a
//! countersignature and an Open Badge this signer made from a test seed, over the exact bytes the webview's
//! countersign.ts and integration/openbadge.ts sign; witnessSigner.test.ts checks them with the webview's verifiers.

use super::*;
use p256::ecdsa::signature::Verifier;
use serde::Deserialize;

const FIXTURE: &str = "../src/ledger/__fixtures__/witness_signed.json";
const SEED: &str = "3a7d1f0e9c2b48a56d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9011223344";

// The countersigning scene of witness.test.ts, on the shared signed fixture (signed_records.json): its lineage, its
// three sessions and their root (`lineageRoot`, checked again by the webview's test).
const SIGNER: &str = "R. Okafor, instructor";
const STATEMENT: &str = "I watched these sessions and they are the learner's own.";
const SIGNED_AT: &str = "2026-10-13T12:00:00.000Z";
const LINEAGE: &str = "5f1e2d3c4b5a69788796a5b4c3d2e1f0";
const COUNT: u32 = 3;
const ROOT: &str = "b7b4191b565a610f2eb3a3e00afa212d5fcb7e15cdcd92ce087221e30918fa3b";
const CREDENTIAL_ID: &str = "urn:uuid:00000000-0000-4000-8000-000000000001";
const ACHIEVEMENT_ID: &str = "urn:uuid:00000000-0000-4000-8000-000000000002";
// countersign.ts COUNTERSIGN_DISCLOSURE; the webview's test compares the whole countersignature, so a copy that
// drifted fails there.
const DISCLOSURE: &str = "This countersignature is held by the signer and has left the learner's device. The learner can \
delete their on-device record at any time; that deletion cannot reach this attestation.";

fn key() -> SigningKey {
  SigningKey::from_slice(&unhex::<32>(SEED).unwrap()).unwrap()
}

fn js(text: &str) -> String {
  serde_json::to_string(text).unwrap()
}

/// countersign.ts `countersignPayload`: JSON.stringify of the six fields, in this order.
fn countersign_payload() -> String {
  format!(
    "{{\"signer\":{},\"statement\":{},\"signedAt\":{},\"lineageId\":{},\"count\":{COUNT},\"root\":{}}}",
    js(SIGNER),
    js(STATEMENT),
    js(SIGNED_AT),
    js(LINEAGE),
    js(ROOT)
  )
}

/// integration/openbadge.ts: the JWS signing input `issueOpenBadgeCredential` builds, for the scene above with fixed ids.
fn open_badge_signing_input(jwk: &PublicJwk) -> String {
  let minimal = format!("{{\"kty\":\"EC\",\"crv\":\"P-256\",\"x\":{},\"y\":{}}}", js(&jwk.x), js(&jwk.y));
  let issuer = format!("did:jwk:{}", b64url(minimal.as_bytes()));
  let header = format!("{{\"alg\":\"ES256\",\"typ\":\"vc+jwt\",\"kid\":{},\"jwk\":{minimal}}}", js(&format!("{issuer}#0")));
  let credential = format!(
    concat!(
      "{{\"@context\":[\"https://www.w3.org/ns/credentials/v2\",\"https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json\"],",
      "\"id\":{cid},\"type\":[\"VerifiableCredential\",\"OpenBadgeCredential\"],",
      "\"issuer\":{{\"id\":{issuer},\"type\":[\"Profile\"],\"name\":{signer}}},",
      "\"validFrom\":{now},\"name\":\"Journeyman practice attestation\",",
      "\"credentialSubject\":{{\"type\":[\"AchievementSubject\"],\"achievement\":{{\"id\":{aid},\"type\":[\"Achievement\"],",
      "\"name\":\"Observed practice\",\"description\":{statement},\"criteria\":{{\"narrative\":{statement}}}}}}},",
      "\"evidence\":[{{\"type\":[\"Evidence\"],\"id\":{evidence},\"name\":\"Journeyman ledger commitment\",",
      "\"description\":{description}}}]}}"
    ),
    cid = js(CREDENTIAL_ID),
    issuer = js(&issuer),
    signer = js(SIGNER),
    now = js(SIGNED_AT),
    aid = js(ACHIEVEMENT_ID),
    statement = js(STATEMENT),
    evidence = js(&format!("urn:journeyman:lineage:{LINEAGE}:root:{ROOT}")),
    description = js(&format!(
      "A witness attested the first {COUNT} session(s) of this lineage; the MMR root above commits their exact content."
    )),
  );
  format!("{}.{}", b64url(header.as_bytes()), b64url(credential.as_bytes()))
}

/// Standard base64 with padding, as countersign.ts writes a signature (`btoa`).
fn b64(bytes: &[u8]) -> String {
  let mut text = b64url(bytes).replace('-', "+").replace('_', "/");
  while text.len() % 4 != 0 {
    text.push('=');
  }
  text
}

fn unb64(text: &str) -> Vec<u8> {
  const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let digits: Vec<u32> = text
    .bytes()
    .filter(|&c| c != b'=')
    .map(|c| ALPHABET.iter().position(|&a| a == c).unwrap() as u32)
    .collect();
  let mut out = Vec::new();
  for chunk in digits.chunks(4) {
    let n = chunk.iter().enumerate().fold(0u32, |n, (i, d)| n | (d << (18 - 6 * i)));
    for i in 0..chunk.len() - 1 {
      out.push((n >> (16 - 8 * i)) as u8);
    }
  }
  out
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
  seed: String,
  public_key_jwk: serde_json::Value,
  countersignature: serde_json::Value,
  open_badge: String,
}

fn fixture() -> Fixture {
  serde_json::from_str(include_str!("../../../src/ledger/__fixtures__/witness_signed.json")).unwrap()
}

/// Writes the shared fixture: `cargo test --lib write_witness_fixture -- --ignored`.
#[test]
#[ignore]
fn write_witness_fixture() {
  let key = key();
  let jwk = public_jwk(&key);
  let payload = countersign_payload();
  let countersignature = serde_json::json!({
    "version": 1,
    "signer": SIGNER,
    "statement": STATEMENT,
    "signedAt": SIGNED_AT,
    "lineageId": LINEAGE,
    "count": COUNT,
    "root": ROOT,
    "publicKeyJwk": jwk,
    "signature": b64(&sign(&key, payload.as_bytes())),
    "disclosure": DISCLOSURE,
  });
  let input = open_badge_signing_input(&jwk);
  let open_badge = format!("{input}.{}", b64url(&sign(&key, input.as_bytes())));
  let doc = serde_json::json!({
    "seed": SEED,
    "publicKeyJwk": jwk,
    "countersignature": countersignature,
    "openBadge": open_badge,
    "scene": { "credentialId": CREDENTIAL_ID, "achievementId": ACHIEVEMENT_ID },
  });
  std::fs::write(FIXTURE, serde_json::to_string_pretty(&doc).unwrap() + "\n").unwrap();
}

#[test]
fn the_fixture_is_this_signers_output_and_verifies_with_the_p256_verifier() {
  let fixture = fixture();
  assert_eq!(fixture.seed, SEED);
  let key = key();
  let jwk = public_jwk(&key);
  assert_eq!(serde_json::to_value(&jwk).unwrap(), fixture.public_key_jwk, "the public key's JWK changed");

  // The countersignature: the same bytes again (RFC 6979 is deterministic), 64 bytes of r||s, and they verify.
  let payload = countersign_payload();
  let cs_sig = unb64(fixture.countersignature["signature"].as_str().unwrap());
  assert_eq!(cs_sig.len(), 64, "IEEE P1363 r||s");
  assert_eq!(cs_sig, sign(&key, payload.as_bytes()).to_vec(), "the fixture and this signer disagree");
  let signature = Signature::from_slice(&cs_sig).unwrap();
  assert!(key.verifying_key().verify(payload.as_bytes(), &signature).is_ok());
  assert!(key.verifying_key().verify(b"another payload", &signature).is_err());

  // The Open Badge: its signing input is what openbadge.ts builds, and its ES256 signature verifies.
  let (input, sig) = fixture.open_badge.rsplit_once('.').unwrap();
  assert_eq!(input, open_badge_signing_input(&jwk));
  assert_eq!(sig, b64url(&sign(&key, input.as_bytes())));
  let signature = Signature::from_slice(&sign(&key, input.as_bytes())).unwrap();
  assert!(key.verifying_key().verify(input.as_bytes(), &signature).is_ok());
}

#[test]
fn base64url_matches_rfc_4648_vectors() {
  for (raw, encoded) in [("", ""), ("f", "Zg"), ("fo", "Zm8"), ("foo", "Zm9v"), ("foob", "Zm9vYg"), ("fooba", "Zm9vYmE"), ("foobar", "Zm9vYmFy")] {
    assert_eq!(b64url(raw.as_bytes()), encoded);
  }
  assert_eq!(b64url(&[0xfb, 0xff]), "-_8");
}

#[test]
fn the_key_is_made_once_kept_owner_only_and_signs_what_verifies() {
  let t = tempfile::TempDir::new().unwrap();
  let dir = t.path().join("ledger");
  let first = load_or_create(&dir).unwrap();
  let path = witness_key_path(&dir);
  assert!(path.exists());
  assert!(!dir.join("witness_key.tmp").exists(), "the temporary file was renamed into place");
  #[cfg(unix)]
  {
    use std::os::unix::fs::PermissionsExt;
    assert_eq!(std::fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
  }
  let again = load_or_create(&dir).unwrap();
  assert_eq!(first.to_bytes(), again.to_bytes(), "one witness key per device");

  let message = b"a countersignature payload";
  let sig = sign(&again, message);
  let verifying = public_jwk(&first);
  let point = first.verifying_key();
  assert!(point.verify(message, &Signature::from_slice(&sig).unwrap()).is_ok());
  assert_eq!((verifying.kty.as_str(), verifying.crv.as_str()), ("EC", "P-256"));
  assert_eq!((verifying.x.len(), verifying.y.len()), (43, 43), "32-byte coordinates, base64url");
}

#[test]
fn a_damaged_key_file_is_refused_and_left_untouched() {
  let t = tempfile::TempDir::new().unwrap();
  let dir = t.path();
  std::fs::write(witness_key_path(dir), "not a key").unwrap();
  assert!(load_or_create(dir).unwrap_err().contains("damaged"));
  assert_eq!(std::fs::read_to_string(witness_key_path(dir)).unwrap(), "not a key");
  // A zero scalar is not a P-256 key either.
  std::fs::write(witness_key_path(dir), "0".repeat(64)).unwrap();
  assert!(load_or_create(dir).is_err());
}
