//! Safe wrappers over the Secure Enclave functions in enclave/enclave.swift (macOS only; build.rs links them).
//!
//! The key never leaves the Secure Enclave: what the ledger keeps in app data is its sealed blob, which only this
//! Mac's Secure Enclave can use.

extern "C" {
  fn jm_enclave_available() -> i32;
  fn jm_enclave_create(blob_out: *mut u8, blob_cap: usize, blob_len: *mut usize, public_out: *mut u8) -> i32;
  fn jm_enclave_sign(blob: *const u8, blob_len: usize, msg: *const u8, msg_len: usize, sig_out: *mut u8, public_out: *mut u8) -> i32;
}

/// Whether this Mac has a Secure Enclave the app may use.
pub fn available() -> bool {
  // SAFETY: no arguments; the Swift function only reads SecureEnclave.isAvailable.
  unsafe { jm_enclave_available() == 1 }
}

/// A new key: its sealed blob and its 65-byte uncompressed public key.
pub fn create() -> Result<(Vec<u8>, [u8; 65]), String> {
  let mut blob = vec![0u8; 1024];
  let mut len = 0usize;
  let mut public = [0u8; 65];
  // SAFETY: every pointer is to a buffer of the capacity passed, and the Swift side writes within it: the blob only
  // after checking it fits `blob_cap`, the public key exactly 65 bytes (P-256 x963), `len` one usize. Rust re-checks
  // `len` against the capacity below before trusting it.
  let rc = unsafe { jm_enclave_create(blob.as_mut_ptr(), blob.len(), &mut len, public.as_mut_ptr()) };
  if rc != 0 || len == 0 || len > blob.len() {
    return Err(format!("the Secure Enclave could not make a key (code {rc})"));
  }
  blob.truncate(len);
  Ok((blob, public))
}

/// Sign `msg` with the key in `blob`: the 64-byte raw signature and the key's public half.
pub fn sign(blob: &[u8], msg: &[u8]) -> Result<([u8; 64], [u8; 65]), String> {
  let mut sig = [0u8; 64];
  let mut public = [0u8; 65];
  // SAFETY: the input slices are valid for their lengths (an empty one is a dangling but non-null pointer with length 0,
  // which Swift's Data(bytes:count:) accepts); the outputs are exactly the sizes the Swift side writes (a 64-byte raw
  // signature, a 65-byte x963 public key; Swift traps rather than overrun if either were shorter).
  let rc = unsafe { jm_enclave_sign(blob.as_ptr(), blob.len(), msg.as_ptr(), msg.len(), sig.as_mut_ptr(), public.as_mut_ptr()) };
  if rc != 0 {
    return Err(format!("the Secure Enclave could not sign (code {rc})"));
  }
  Ok((sig, public))
}
