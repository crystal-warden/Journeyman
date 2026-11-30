//! The witness's signing key: the one key a person uses to countersign other learners' records (the webview's
//! ledger/witness.ts).
//!
//! It is an ECDSA P-256 key kept as a file in the ledger folder beside the device key (device_key.rs), made on first
//! use from the operating system's randomness, written owner-only and atomically. The private half never leaves this
//! process: the webview gets the public key and asks for signatures, so no key object is ever stored by the webview.
//! It used to be a WebCrypto key in IndexedDB, and on macOS WebKit wraps every stored WebCrypto key with a
//! "WebCrypto Master Key" in the login keychain, which a differently signed build can read only after the keychain
//! password prompt. A file read by the app's own process asks the keychain nothing.
//!
//! Signatures are what WebCrypto's ECDSA P-256 with SHA-256 produced: IEEE P1363, r||s, 64 bytes, over the SHA-256 of
//! the message. So a countersignature (countersign.ts) and an Open Badge (integration/openbadge.ts, JOSE ES256) made
//! here verify with the webview's verifiers unchanged, and those signed with the old WebCrypto key still verify,
//! since each carries its own public key.
//!
//! Delete My Data removes it with the rest of the ledger folder (workspace/fs.rs), and it is never in a private backup:
//! the backup is built by the webview, which can read only the public half.

use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use crate::encoding::{b64url, hex, unhex};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// One maker at a time, so two first calls never make two keys.
static KEY_LOCK: Mutex<()> = Mutex::new(());

/// The most a single signature request may cover: a countersignature payload or an Open Badge's signing input is a
/// few kilobytes.
pub const MAX_MESSAGE: usize = 1 << 20;

pub fn witness_key_path(ledger_dir: &Path) -> PathBuf {
  ledger_dir.join("witness_key")
}

/// The public half as WebCrypto exported it (`exportKey("jwk", publicKey)` on a P-256 verify key), so a
/// countersignature's `publicKeyJwk` and an Open Badge's `did:jwk` keep the shape they always had.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct PublicJwk {
  pub kty: String,
  pub crv: String,
  pub x: String,
  pub y: String,
  pub ext: bool,
  pub key_ops: Vec<String>,
}

/// The witness key, made on first use. A damaged file is an error and is left untouched, as the device key's is:
/// replacing it silently would change who a witness is.
pub fn load_or_create(ledger_dir: &Path) -> Result<SigningKey, String> {
  let _guard = KEY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
  let path = witness_key_path(ledger_dir);
  match std::fs::read_to_string(&path) {
    Ok(text) => {
      let secret = unhex::<32>(text.trim()).ok_or("the witness key file is damaged; it was left untouched")?;
      return SigningKey::from_slice(&secret).map_err(|_| "the witness key file is damaged; it was left untouched".to_string());
    }
    Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.to_string()),
    Err(_) => {}
  }
  // A P-256 secret is a scalar in [1, n): 32 random bytes are one with overwhelming odds, and are drawn again if not.
  let key = loop {
    let mut secret = [0u8; 32];
    getrandom::fill(&mut secret).map_err(|e| format!("no randomness for a witness key: {e}"))?;
    if let Ok(key) = SigningKey::from_slice(&secret) {
      break key;
    }
  };
  super::write_secret(&path, &hex(&key.to_bytes()))?;
  Ok(key)
}

/// The public half in WebCrypto's JWK shape.
pub fn public_jwk(key: &SigningKey) -> PublicJwk {
  let point = key.verifying_key().to_sec1_point(false);
  PublicJwk {
    kty: "EC".into(),
    crv: "P-256".into(),
    x: b64url(point.x().expect("an uncompressed point has x")),
    y: b64url(point.y().expect("an uncompressed point has y")),
    ext: true,
    key_ops: vec!["verify".into()],
  }
}

/// ECDSA P-256 over SHA-256 of `message`, as IEEE P1363 r||s (64 bytes): WebCrypto's and JOSE ES256's form.
/// Deterministic (RFC 6979), so a test can require exact bytes.
pub fn sign(key: &SigningKey, message: &[u8]) -> [u8; 64] {
  let sig: Signature = key.sign(message);
  let mut out = [0u8; 64];
  out.copy_from_slice(&sig.to_bytes());
  out
}

fn ledger_dir(app: &tauri::AppHandle) -> PathBuf {
  crate::workspace::app_data_base(app).join("ledger")
}

/// The witness key's public half, making the key the first time it is asked for.
#[tauri::command]
pub fn witness_public_key(app: tauri::AppHandle) -> Result<PublicJwk, String> {
  Ok(public_jwk(&load_or_create(&ledger_dir(&app))?))
}

/// Sign `message` with the witness key: the 64-byte r||s signature.
#[tauri::command]
pub fn witness_sign(app: tauri::AppHandle, message: Vec<u8>) -> Result<Vec<u8>, String> {
  if message.len() > MAX_MESSAGE {
    return Err(format!("a witness signature covers at most {MAX_MESSAGE} bytes"));
  }
  Ok(sign(&load_or_create(&ledger_dir(&app))?, &message).to_vec())
}

#[cfg(test)]
#[path = "witness_key_tests.rs"]
mod tests;
