//! Which pack verification key a release build compiles in. Shared by build.rs and the library's tests, so the rule
//! the build follows is the rule the tests check.
//!
//! The `JOURNEYMAN_PACK_PUBKEY` environment variable wins when it is set and not blank. Otherwise the key is the one
//! committed in `pack-pubkey.txt`, the public half of the key that signs the published packs. A debug build reads
//! only the environment, so it keeps trusting the developer's local key (`pack/install.rs`).

/// The committed key file, beside Cargo.toml.
pub const KEY_FILE: &str = "pack-pubkey.txt";

/// Where the compiled-in key came from.
#[derive(Debug, PartialEq, Eq)]
pub enum KeySource {
  Env,
  File,
  Missing,
}

/// The key a release build uses: the environment value when it is set and not blank, else the file's first
/// non-blank line, else nothing. The value is trimmed and returned as found, so a malformed one is still reported.
pub fn resolve_release_key(env: Option<&str>, file: Option<&str>) -> (String, KeySource) {
  if let Some(v) = env.map(str::trim).filter(|v| !v.is_empty()) {
    return (v.to_string(), KeySource::Env);
  }
  if let Some(v) = file.and_then(|f| f.lines().map(str::trim).find(|l| !l.is_empty())) {
    return (v.to_string(), KeySource::File);
  }
  (String::new(), KeySource::Missing)
}

/// Whether a key is 64 hex characters, the form `pack/install.rs` accepts.
pub fn well_formed(key: &str) -> bool {
  key.len() == 64 && key.chars().all(|c| c.is_ascii_hexdigit())
}

#[cfg(test)]
mod tests {
  use super::*;

  const PUBLISHED: &str = "c8a029d332c89076b770d2b30a8d47c0b3f8f7035cc9e93f18ac772d2b86e70e";

  #[test]
  fn the_environment_wins_over_the_file() {
    let other = "ab".repeat(32);
    assert_eq!(resolve_release_key(Some(&other), Some(PUBLISHED)), (other, KeySource::Env));
  }

  #[test]
  fn a_blank_environment_value_falls_back_to_the_file() {
    for env in [None, Some(""), Some("  \n")] {
      assert_eq!(resolve_release_key(env, Some(&format!("{PUBLISHED}\n"))), (PUBLISHED.to_string(), KeySource::File));
    }
  }

  #[test]
  fn nothing_set_is_missing_and_not_well_formed() {
    let (key, source) = resolve_release_key(None, None);
    assert_eq!(source, KeySource::Missing);
    assert!(!well_formed(&key));
    assert_eq!(resolve_release_key(None, Some("\n\n")).1, KeySource::Missing);
  }

  #[test]
  fn a_malformed_key_is_returned_so_the_build_can_warn() {
    let (key, source) = resolve_release_key(Some("short"), Some(PUBLISHED));
    assert_eq!((key.as_str(), source), ("short", KeySource::Env));
    assert!(!well_formed("short"));
    assert!(!well_formed(&"g".repeat(64)));
    assert!(well_formed(&"AB".repeat(32)));
  }

  #[test]
  fn the_committed_file_holds_the_published_key() {
    let file = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(KEY_FILE)).expect("the committed key file");
    let (key, source) = resolve_release_key(None, Some(&file));
    assert_eq!(source, KeySource::File);
    assert_eq!(key, PUBLISHED);
    assert!(well_formed(&key));
  }
}
