//! Which pack signatures this app accepts, and which it refuses although they verify.
//!
//! A pack archive carries one Ed25519 signature over its `archive_manifest.json` (`install.rs`). This app trusts a
//! small set of public keys, not one: the current key and, during a rotation, the next one, so a release can start
//! trusting a new key before any pack is signed with it and learners' installs keep working across the switch.
//! Both are compiled in from build variables (`install::get_pack_trust`).
//!
//! Against a key or a pack that must no longer be accepted the app carries a revocation list, compiled in from
//! `revocations.json` beside this file:
//!
//! - `revoked_keys`: public keys (64 hex characters) whose signatures are refused even when the key is also configured
//!   as trusted. Revocation always wins.
//! - `revoked_digests`: the SHA-256 (64 hex characters) of a signed `archive_manifest.json`, which names one pack
//!   version exactly (it lists every file's digest). That version is refused whoever signed it.
//! - `min_pack_versions`: per pack id, the oldest version this app accepts. A version below it is refused at install,
//!   at load and when going back to a kept version, so "Go back to version" cannot restore a vulnerable release.
//!
//! The same checks run on a pack already installed: the install keeps the signed manifest and its signature beside
//! the pack (`install::SIGNED_DIR`), so a revocation shipped in a later app release reaches packs installed before it.

use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::Deserialize;
use std::cmp::Ordering;
use std::collections::BTreeMap;

/// The revocation list this build carries.
const REVOCATIONS_JSON: &str = include_str!("revocations.json");

#[derive(Debug, Clone, Default, Deserialize)]
pub struct RevokedKey {
    /// The public key, 64 lowercase hex characters.
    pub key: String,
    #[serde(default)]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
pub struct RevokedDigest {
    /// SHA-256 of the signed `archive_manifest.json`, 64 lowercase hex characters.
    pub digest: String,
    #[serde(default)]
    pub pack: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub reason: Option<String>,
}

/// The `format` a revocation list must name.
pub const REVOCATIONS_FORMAT: &str = "journeyman-pack-revocations/1";

#[derive(Debug, Clone, Default, Deserialize)]
pub struct Revocations {
    /// Always [`REVOCATIONS_FORMAT`].
    #[serde(default)]
    pub format: String,
    #[serde(default)]
    pub revoked_keys: Vec<RevokedKey>,
    #[serde(default)]
    pub revoked_digests: Vec<RevokedDigest>,
    #[serde(default)]
    pub min_pack_versions: BTreeMap<String, String>,
}

fn hex64_ok(s: &str) -> bool {
    crate::toolchain::sha256_hex_ok(s)
}

impl Revocations {
    /// Parse and check a revocation list: every key and digest 64 lowercase hex characters, every minimum a version
    /// that parses. A malformed list is an error, never a list that silently revokes less.
    pub fn parse(text: &str) -> Result<Self, String> {
        let r: Revocations = serde_json::from_str(text).map_err(|e| format!("The pack revocation list does not parse: {e}"))?;
        if r.format != REVOCATIONS_FORMAT {
            return Err(format!("The pack revocation list's format is {:?}, not {REVOCATIONS_FORMAT:?}", r.format));
        }
        for k in &r.revoked_keys {
            if !hex64_ok(&k.key) {
                return Err(format!("Revoked key {:?} is not 64 lowercase hex characters", k.key));
            }
        }
        for d in &r.revoked_digests {
            if !hex64_ok(&d.digest) {
                return Err(format!("Revoked digest {:?} is not 64 lowercase hex characters", d.digest));
            }
        }
        for (id, v) in &r.min_pack_versions {
            if super::version::compare(v, v).is_none() {
                return Err(format!("The minimum version {v:?} for pack {id:?} does not parse"));
            }
        }
        Ok(r)
    }

    /// The list compiled into this build.
    pub fn compiled() -> Result<Self, String> {
        Self::parse(REVOCATIONS_JSON)
    }
}

/// A short, readable name for a key in messages and logs: its first 16 hex characters.
pub fn key_id(key: &[u8; 32]) -> String {
    crate::encoding::hex(&key[..8])
}

/// The digest a revocation names: SHA-256 of the signed manifest's bytes.
pub fn manifest_digest(manifest_bytes: &[u8]) -> String {
    crate::encoding::sha256_hex_of_bytes(manifest_bytes)
}

/// The keys this app accepts and the revocations it applies.
#[derive(Debug, Clone)]
pub struct PackTrust {
    keys: Vec<[u8; 32]>,
    revoked_keys: Vec<[u8; 32]>,
    revoked_digests: Vec<RevokedDigest>,
    min_pack_versions: BTreeMap<String, String>,
}

impl PackTrust {
    /// Trust `keys` (current first, then next) under `revocations`.
    pub fn new(keys: Vec<[u8; 32]>, revocations: Revocations) -> Result<Self, String> {
        let revoked_keys = revocations
            .revoked_keys
            .iter()
            .map(|k| {
                let bytes = super::install::decode_hex(&k.key)?;
                bytes.try_into().map_err(|_| format!("Revoked key {:?} is not 32 bytes", k.key))
            })
            .collect::<Result<Vec<[u8; 32]>, String>>()?;
        let mut unique: Vec<[u8; 32]> = Vec::new();
        for k in keys {
            if !unique.contains(&k) {
                unique.push(k);
            }
        }
        Ok(Self {
            keys: unique,
            revoked_keys,
            revoked_digests: revocations.revoked_digests,
            min_pack_versions: revocations.min_pack_versions,
        })
    }

    /// One key and nothing revoked (tests, and callers holding a single key).
    pub fn single(key: [u8; 32]) -> Self {
        Self::new(vec![key], Revocations::default()).expect("an empty revocation list is valid")
    }

    /// The configured keys that are not revoked, in order.
    pub fn usable_keys(&self) -> impl Iterator<Item = &[u8; 32]> {
        self.keys.iter().filter(move |k| !self.revoked_keys.contains(k))
    }

    /// Verify `sig_hex` over `manifest_bytes`: it must verify under a trusted key that is not revoked, and the
    /// manifest's digest must not be revoked. Returns the digest. A signature that verifies only under a revoked key
    /// says so, so the learner (and the log) can tell a revoked pack from a foreign one.
    pub fn verify(&self, manifest_bytes: &[u8], sig_hex: &str) -> Result<String, String> {
        let sig_bytes = super::install::decode_hex(sig_hex).map_err(|_| "Signature in archive is not valid hex".to_string())?;
        let sig_array: [u8; 64] = sig_bytes.try_into().map_err(|_| "Signature length is invalid (expected 64 bytes)".to_string())?;
        let signature = Signature::from_bytes(&sig_array);
        let verifies = |key: &[u8; 32]| VerifyingKey::from_bytes(key).is_ok_and(|vk| vk.verify(manifest_bytes, &signature).is_ok());
        if !self.usable_keys().any(&verifies) {
            if let Some(k) = self.revoked_keys.iter().find(|k| verifies(k)) {
                return Err(format!(
                    "This pack is signed with a revoked key ({}), so it is refused. Install the pack again from a current release.",
                    key_id(k)
                ));
            }
            return Err("Signature verification failed: the pack is not signed by a key this app trusts".into());
        }
        let digest = manifest_digest(manifest_bytes);
        if let Some(d) = self.revoked_digests.iter().find(|d| d.digest.eq_ignore_ascii_case(&digest)) {
            let what = match (&d.pack, &d.version) {
                (Some(p), Some(v)) => format!("{p} {v}"),
                _ => "This pack version".into(),
            };
            return Err(format!("{what} has been withdrawn, so it is refused. Install the pack again from a current release."));
        }
        Ok(digest)
    }

    /// Refuse `version` of `pack_id` when it is below this app's minimum for that pack, or below `declared_floor` (the
    /// minimum a newer installed version of the pack declares, its `min_pack_version`). With a floor, a version that
    /// is missing or does not parse is refused (fails closed).
    pub fn check_version(&self, pack_id: &str, version: Option<&str>, declared_floor: Option<&str>) -> Result<(), String> {
        let floors = self.min_pack_versions.get(pack_id).map(String::as_str).into_iter().chain(declared_floor);
        for floor in floors.map(str::trim).filter(|f| !f.is_empty()) {
            let ok = version.is_some_and(|v| matches!(super::version::compare(v, floor), Some(Ordering::Greater | Ordering::Equal)));
            if !ok {
                return Err(format!(
                    "{pack_id} {} is older than {floor}, the oldest version of this pack Journeyman accepts, so it is refused.",
                    version.unwrap_or("(no version)")
                ));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::Signer;

    fn signed(seed: u8, msg: &[u8]) -> ([u8; 32], String) {
        let sk = ed25519_dalek::SigningKey::from_bytes(&[seed; 32]);
        (sk.verifying_key().to_bytes(), crate::encoding::hex(&sk.sign(msg).to_bytes()))
    }

    #[test]
    fn the_committed_revocation_list_parses() {
        Revocations::compiled().expect("revocations.json is a valid revocation list");
    }

    #[test]
    fn a_malformed_revocation_list_is_an_error() {
        let f = format!("\"format\": \"{REVOCATIONS_FORMAT}\"");
        assert!(Revocations::parse(&format!("{{{f}}}")).is_ok());
        assert!(Revocations::parse(&format!(r#"{{{f}, "revoked_keys": [{{"key": "abc"}}]}}"#)).is_err());
        assert!(Revocations::parse(&format!(r#"{{{f}, "revoked_digests": [{{"digest": "ABCD"}}]}}"#)).is_err());
        assert!(Revocations::parse(&format!(r#"{{{f}, "min_pack_versions": {{"python": "not a version"}}}}"#)).is_err());
        assert!(Revocations::parse("[]").is_err());
        assert!(Revocations::parse("{}").is_err(), "a list that does not name its format is refused");
    }

    #[test]
    fn either_trusted_key_verifies_and_a_revoked_one_never_does() {
        let msg = b"{\"files\":{}}";
        let (current, _) = signed(1, msg);
        let (next, by_next) = signed(2, msg);
        let trust = PackTrust::new(vec![current, next], Revocations::default()).unwrap();
        assert!(trust.verify(msg, &by_next).is_ok(), "the next key is trusted before the switch");

        let revoked = Revocations { revoked_keys: vec![RevokedKey { key: crate::encoding::hex(&next), reason: None }], ..Default::default() };
        let trust = PackTrust::new(vec![current, next], revoked).unwrap();
        let err = trust.verify(msg, &by_next).unwrap_err();
        assert!(err.contains("revoked key"), "{err}");
        assert_eq!(trust.usable_keys().count(), 1);
    }

    #[test]
    fn a_revoked_digest_is_refused_under_a_trusted_key() {
        let msg = b"{\"files\":{\"a\":\"b\"}}";
        let (key, sig) = signed(3, msg);
        let rev = Revocations {
            revoked_digests: vec![RevokedDigest { digest: manifest_digest(msg), pack: Some("py".into()), version: Some("1.0.0".into()), reason: None }],
            ..Default::default()
        };
        let err = PackTrust::new(vec![key], rev).unwrap().verify(msg, &sig).unwrap_err();
        assert!(err.contains("py 1.0.0 has been withdrawn"), "{err}");
    }

    #[test]
    fn version_floors_come_from_the_app_and_from_the_pack() {
        let rev = Revocations { min_pack_versions: [("py".to_string(), "1.2.0".to_string())].into(), ..Default::default() };
        let trust = PackTrust::new(vec![[0u8; 32]], rev).unwrap();
        assert!(trust.check_version("py", Some("1.1.9"), None).is_err());
        assert!(trust.check_version("py", Some("1.2.0"), None).is_ok());
        assert!(trust.check_version("py", None, None).is_err(), "no version under a floor fails closed");
        assert!(trust.check_version("py", Some("1.3.0"), Some("1.4.0")).is_err());
        assert!(trust.check_version("rs", Some("0.1.0"), None).is_ok());
        assert!(trust.check_version("rs", Some("junk"), Some("0.1.0")).is_err());
    }
}
