//! This device's signing key: every record the backend appends is signed over its hash.
//!
//! The hash chain shows a record has not changed since it was written; the signature shows which device
//! wrote it, so a forest merged from several devices (and, later, an organisation's countersigned copy)
//! can tell the lineages apart by key rather than by an id anyone could copy.
//!
//! Two kinds of key, told apart by their public half's length, so no record needs a new field:
//!   - an Ed25519 key (32-byte public key), a file in app data the machine's owner can read: it identifies the
//!     device, it does not prove the learner could not sign;
//!   - on a Mac with a Secure Enclave, an ECDSA P-256 key (65-byte public key) made and held inside the Secure
//!     Enclave (enclave.rs). App data keeps only its sealed blob, which no other machine can use, so records
//!     signed with it cannot be signed anywhere else. A reader still cannot tell from the file that the key was
//!     hardware-held, so an export says "signed", not "witnessed", until Apple attests the key (EXPORT_DESIGN 5.2).
//!
//! The signature sits beside the record's hash, outside the canonical form, so it changes nothing that
//! already verifies; records written before keys existed carry none.

use crate::encoding::{hex, unhex};
use ed25519_dalek::{Signature, Signer, SigningKey, VerifyingKey};
// Ed25519's `Verifier`; p256 0.14 is on the next major of the `signature` crate, so its call is written out in full.
use ed25519_dalek::Verifier;
use serde::Serialize;
use std::path::{Path, PathBuf};

use super::chain::SessionRecord;

pub fn key_path(ledger_dir: &Path) -> PathBuf {
  ledger_dir.join("device_key")
}

/// Where the Secure Enclave key's sealed blob and public key are kept (hex, one per line).
pub fn enclave_key_path(ledger_dir: &Path) -> PathBuf {
  ledger_dir.join("device_key.enclave")
}

/// The key this device signs records with.
pub enum DeviceKey {
  File(SigningKey),
  #[cfg(target_os = "macos")]
  Enclave { blob: Vec<u8>, public: [u8; 65] },
}

/// The device key: the Secure Enclave's where the Mac has one, else the file key. A Secure Enclave key, once made,
/// is used from then on; records signed before keep the key that signed them, and both keys verify.
pub fn load_or_create_device_key(ledger_dir: &Path) -> Result<DeviceKey, String> {
  #[cfg(target_os = "macos")]
  if super::enclave::available() {
    if let Ok(key) = load_or_create_enclave(ledger_dir) {
      return Ok(key);
    }
  }
  load_or_create(ledger_dir).map(DeviceKey::File)
}

#[cfg(target_os = "macos")]
fn load_or_create_enclave(ledger_dir: &Path) -> Result<DeviceKey, String> {
  let path = enclave_key_path(ledger_dir);
  if let Ok(text) = std::fs::read_to_string(&path) {
    let mut lines = text.lines();
    let public = lines.next().and_then(unhex::<65>).ok_or("the Secure Enclave key file is damaged")?;
    let blob = lines.next().and_then(crate::encoding::unhex_vec).ok_or("the Secure Enclave key file is damaged")?;
    return Ok(DeviceKey::Enclave { blob, public });
  }
  let (blob, public) = super::enclave::create()?;
  super::write_secret(&path, &format!("{}\n{}\n", hex(&public), hex(&blob)))?;
  Ok(DeviceKey::Enclave { blob, public })
}

/// Sign a record with the device key. A Secure Enclave that fails to sign (the key was reset with the Mac) falls
/// back to the file key, so a record is never left unsigned for it.
pub fn sign_with(record: &mut SessionRecord, key: &DeviceKey, ledger_dir: &Path) -> Result<(), String> {
  let (public, sig) = sign_hash(&record.hash, key, ledger_dir)?;
  record.device_key = Some(public);
  record.device_sig = Some(sig);
  Ok(())
}

/// Sign a hash (its hex text) with the device key: the signing public key and the signature, both hex, checkable
/// with `signature_holds`. Records and the mentor's text provenance (mentor/provenance.rs) are signed this one way.
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
pub fn sign_hash(hash: &str, key: &DeviceKey, ledger_dir: &Path) -> Result<(String, String), String> {
  match key {
    DeviceKey::File(k) => Ok(file_sign(hash, k)),
    #[cfg(target_os = "macos")]
    DeviceKey::Enclave { blob, .. } => match super::enclave::sign(blob, hash.as_bytes()) {
      Ok((sig, public)) => Ok((hex(&public), hex(&sig))),
      Err(_) => Ok(file_sign(hash, &load_or_create(ledger_dir)?)),
    },
  }
}

pub(super) fn file_sign(hash: &str, key: &SigningKey) -> (String, String) {
  (hex(key.verifying_key().as_bytes()), hex(&key.sign(hash.as_bytes()).to_bytes()))
}

/// The device key, made on first use: 32 random bytes from the operating system, owner-only on Unix.
pub fn load_or_create(ledger_dir: &Path) -> Result<SigningKey, String> {
  let path = key_path(ledger_dir);
  if let Ok(text) = std::fs::read_to_string(&path) {
    let secret = unhex::<32>(text.trim()).ok_or("the device key file is damaged; it was left untouched")?;
    return Ok(SigningKey::from_bytes(&secret));
  }
  let mut secret = [0u8; 32];
  getrandom::fill(&mut secret).map_err(|e| format!("no randomness for a device key: {e}"))?;
  super::write_secret(&path, &hex(&secret))?;
  Ok(SigningKey::from_bytes(&secret))
}

/// Sign a record over its hash, and name the key that signed it.
pub fn sign(record: &mut SessionRecord, key: &SigningKey) {
  let (public, sig) = file_sign(&record.hash, key);
  record.device_key = Some(public);
  record.device_sig = Some(sig);
}

/// Whether `sig` is `key`'s signature over the record hash: Ed25519 for a 32-byte key, ECDSA P-256 over SHA-256
/// (a Secure Enclave key, raw r||s) for a 65-byte uncompressed key.
pub fn signature_holds(hash: &str, key: &str, sig: &str) -> bool {
  if key.len() == 64 {
    return unhex::<32>(key)
      .and_then(|k| VerifyingKey::from_bytes(&k).ok())
      .zip(unhex::<64>(sig).map(|s| Signature::from_bytes(&s)))
      .is_some_and(|(k, s)| k.verify(hash.as_bytes(), &s).is_ok());
  }
  unhex::<65>(key)
    .and_then(|k| p256::ecdsa::VerifyingKey::from_sec1_bytes(&k).ok())
    .zip(unhex::<64>(sig).and_then(|s| p256::ecdsa::Signature::from_slice(&s).ok()))
    .is_some_and(|(k, s)| p256::ecdsa::signature::Verifier::verify(&k, hash.as_bytes(), &s).is_ok())
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignatureReport {
  pub signed: usize,
  pub valid: usize,
  pub unsigned: usize,
  /// Positions of records whose signature does not match their hash and key.
  pub invalid_at: Vec<usize>,
}

/// Check every record's device signature. A record with none (written before keys existed) is counted,
/// not failed. The hash itself is checked by `verify_chain`; this checks who signed it.
pub fn verify(records: &[SessionRecord]) -> SignatureReport {
  let mut report = SignatureReport::default();
  for (i, r) in records.iter().enumerate() {
    let (Some(key), Some(sig)) = (&r.device_key, &r.device_sig) else {
      report.unsigned += 1;
      continue;
    };
    report.signed += 1;
    let ok = signature_holds(&r.hash, key, sig);
    if ok {
      report.valid += 1;
    } else {
      report.invalid_at.push(i);
    }
  }
  report
}
