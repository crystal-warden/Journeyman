//! The one hex, base64url and SHA-256 hex code in the app. A hash, a key or a signature written as text is encoded and
//! decoded here and nowhere else. The webview has the same rules (`src/utils/encoding.ts` and `src/utils/sha256.ts`),
//! and both sides are tested against one vector file (`src/ledger/__fixtures__/encoding_vectors.json`).

use sha2::{Digest, Sha256};

/// Bytes as lowercase hex, two characters a byte.
pub fn hex(bytes: &[u8]) -> String {
  bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Hex text as bytes, or `None`. Only the digits 0 to 9 and the letters a to f in either case are accepted, and the
/// text must be two characters a byte, so no sign, space or prefix is skipped over (`u8::from_str_radix` accepts a
/// leading `+`, which the webview's decoder does not).
pub fn unhex_vec(text: &str) -> Option<Vec<u8>> {
  if text.len() % 2 != 0 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
    return None;
  }
  text.as_bytes().chunks(2).map(|pair| Some((digit(pair[0])? << 4) | digit(pair[1])?)).collect()
}

/// Hex text as exactly `N` bytes, or `None`. The rules are `unhex_vec`'s.
pub fn unhex<const N: usize>(text: &str) -> Option<[u8; N]> {
  if text.len() != 2 * N {
    return None;
  }
  unhex_vec(text)?.try_into().ok()
}

fn digit(b: u8) -> Option<u8> {
  char::from(b).to_digit(16).map(|d| d as u8)
}

/// Base64url without padding (RFC 7515), as a JWK's coordinates are written.
pub fn b64url(bytes: &[u8]) -> String {
  const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
  for chunk in bytes.chunks(3) {
    let n = (u32::from(chunk[0]) << 16) | (u32::from(*chunk.get(1).unwrap_or(&0)) << 8) | u32::from(*chunk.get(2).unwrap_or(&0));
    let chars = chunk.len() + 1;
    for i in 0..chars {
      out.push(ALPHABET[((n >> (18 - 6 * i)) & 63) as usize] as char);
    }
  }
  out
}

/// The SHA-256 of bytes, as lowercase hex.
pub fn sha256_hex_of_bytes(bytes: &[u8]) -> String {
  hex(&Sha256::digest(bytes))
}

/// The SHA-256 of a text's UTF-8 bytes, as lowercase hex.
pub fn sha256_hex(text: &str) -> String {
  sha256_hex_of_bytes(text.as_bytes())
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::Value;

  fn vectors() -> Value {
    serde_json::from_str(include_str!("../../src/ledger/__fixtures__/encoding_vectors.json")).unwrap()
  }

  fn bytes_of(v: &Value) -> Vec<u8> {
    v.as_array().unwrap().iter().map(|n| n.as_u64().unwrap() as u8).collect()
  }

  #[test]
  fn hex_encodes_the_shared_vectors() {
    for case in vectors()["hex_encode"].as_array().unwrap() {
      assert_eq!(hex(&bytes_of(&case["bytes"])), case["hex"].as_str().unwrap());
    }
  }

  #[test]
  fn hex_decodes_the_shared_vectors_and_refuses_the_same_inputs_as_the_webview() {
    for case in vectors()["hex_decode"].as_array().unwrap() {
      let text = case["text"].as_str().unwrap();
      let want = (!case["bytes"].is_null()).then(|| bytes_of(&case["bytes"]));
      let n = case["length"].as_u64().unwrap() as usize;
      assert_eq!(unhex_vec(text).filter(|v| v.len() == n), want, "unhex_vec {text:?}");
      let fixed = match n {
        0 => unhex::<0>(text).map(|a| a.to_vec()),
        1 => unhex::<1>(text).map(|a| a.to_vec()),
        2 => unhex::<2>(text).map(|a| a.to_vec()),
        4 => unhex::<4>(text).map(|a| a.to_vec()),
        other => panic!("add a width {other} to this test"),
      };
      assert_eq!(fixed, want, "unhex {text:?} as {n} bytes");
    }
  }

  #[test]
  fn a_leading_plus_is_not_a_hex_digit() {
    assert_eq!(unhex::<1>("+1"), None);
    assert_eq!(unhex::<2>("+1+2"), None);
    assert_eq!(u8::from_str_radix("+1", 16), Ok(1), "the standard parser would have accepted it");
  }

  #[test]
  fn base64url_encodes_the_shared_vectors() {
    for case in vectors()["b64url"].as_array().unwrap() {
      assert_eq!(b64url(&bytes_of(&case["bytes"])), case["text"].as_str().unwrap());
    }
  }

  #[test]
  fn sha256_matches_the_known_digests() {
    assert_eq!(sha256_hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    assert_eq!(sha256_hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    assert_eq!(sha256_hex_of_bytes(b"abc"), sha256_hex("abc"));
  }
}
