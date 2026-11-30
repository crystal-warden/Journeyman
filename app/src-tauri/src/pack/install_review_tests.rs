//! November 2026 security review: what a signed archive may still not do.

use super::*;
use ed25519_dalek::Signer;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::fs::File;
use tempfile::TempDir;

const TEST_SECRET_KEY: [u8; 32] = [42u8; 32];

fn raw_entry(tar: &mut tar::Builder<flate2::write::GzEncoder<File>>, name: &[u8], payload: &[u8]) {
    let mut header = tar::Header::new_gnu();
    header.set_size(payload.len() as u64);
    header.as_mut_bytes()[..name.len()].copy_from_slice(name);
    header.set_cksum();
    tar.append(&header, payload).unwrap();
}

fn key() -> PackTrust {
    PackTrust::single(ed25519_dalek::SigningKey::from_bytes(&TEST_SECRET_KEY).verifying_key().to_bytes())
}

/// A signed archive holding `entries` (name, body) after its manifest and signature, each name in the signed manifest
/// (a repeated name keeps its last digest), with an optional signed `pack` block.
fn signed_archive_of(dir: &std::path::Path, entries: &[(&str, &str)], info: Option<serde_json::Value>) -> std::path::PathBuf {
    let digest = |b: &[u8]| format!("{:x}", Sha256::digest(b));
    let mut files = serde_json::Map::new();
    for (name, body) in entries {
        files.insert(name.to_string(), json!(digest(body.as_bytes())));
    }
    let mut am = json!({ "files": files });
    if let Some(info) = info {
        am["pack"] = info;
    }
    let am = serde_json::to_vec_pretty(&am).unwrap();
    let sk = ed25519_dalek::SigningKey::from_bytes(&TEST_SECRET_KEY);
    let sig: String = sk.sign(&am).to_bytes().iter().map(|b| format!("{b:02x}")).collect();
    let path = dir.join("hostile.jmpack");
    let gz = flate2::write::GzEncoder::new(File::create(&path).unwrap(), flate2::Compression::default());
    let mut tar = tar::Builder::new(gz);
    raw_entry(&mut tar, b"archive_manifest.json", &am);
    raw_entry(&mut tar, b"signature.sig", sig.as_bytes());
    for (name, body) in entries {
        raw_entry(&mut tar, name.as_bytes(), body.as_bytes());
    }
    tar.into_inner().unwrap().finish().unwrap();
    path
}

const OK_MANIFEST: &str = r#"{"id":"py","name":"Py","version":"1.0.0"}"#;

#[test]
fn names_that_differ_only_in_case_are_refused() {
    // On macOS and Windows these are one file: the second would replace the first after both passed their digests.
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let both = signed_archive_of(t.path(), &[("manifest.json", OK_MANIFEST), ("lessons/One.md", "a"), ("lessons/one.md", "b")], None);
    let err = verify_and_extract_pack(&both, &app, &key(), None).unwrap_err();
    assert!(err.contains("differing only in case"), "{err}");
    assert!(!app.join("packs").join("py").exists(), "nothing was installed");
    // The same name twice is no better: the entry written last is the one kept.
    let twice = signed_archive_of(t.path(), &[("manifest.json", OK_MANIFEST), ("lessons/one.md", "a"), ("lessons/one.md", "a")], None);
    assert!(verify_and_extract_pack(&twice, &app, &key(), None).is_err());
}

#[test]
fn the_installers_own_folder_is_refused_in_any_case() {
    // `.JMSIG` is `.jmsig` on a case-insensitive disk: an archive could plant the signature copy a later start trusts.
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let planted = signed_archive_of(t.path(), &[("manifest.json", OK_MANIFEST), (".JMSIG/archive_manifest.json", "{}")], None);
    let err = verify_and_extract_pack(&planted, &app, &key(), None).unwrap_err();
    assert!(err.contains("keeps for itself"), "{err}");
}

#[test]
fn the_signed_pack_block_must_match_the_installed_manifest() {
    // The update path decides "newer" from the signed block and installs manifest.json: they must be one pack.
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let lies = signed_archive_of(t.path(), &[("manifest.json", OK_MANIFEST)], Some(json!({"id": "py", "version": "9.9.9"})));
    let err = verify_and_extract_pack(&lies, &app, &key(), None).unwrap_err();
    assert!(err.contains("different packs or versions"), "{err}");
    let other = signed_archive_of(t.path(), &[("manifest.json", OK_MANIFEST)], Some(json!({"id": "rs", "version": "1.0.0"})));
    assert!(verify_and_extract_pack(&other, &app, &key(), None).is_err());
    let honest = signed_archive_of(t.path(), &[("manifest.json", OK_MANIFEST)], Some(json!({"id": "py", "version": "1.0.0"})));
    assert_eq!(verify_and_extract_pack(&honest, &app, &key(), None).unwrap(), "py");
}

/// A backslash is a path separator on Windows and an ordinary character on Unix, where `..\..\..\x` is one plain
/// component. The installer turns `\` into `/` before it joins the name to the staging folder, so the check has to be of
/// that normalized name: checked on the original, the entry was written two folders above the staging folder, before
/// any digest was compared.
#[test]
fn a_backslash_name_cannot_climb_out_of_the_staging_folder() {
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let body = "planted";
    // The signed manifest names the normalized path, so the entry's digest is found and matches; the entry itself is
    // spelled with backslashes.
    let path = t.path().join("backslash.jmpack");
    let digest = |b: &[u8]| format!("{:x}", Sha256::digest(b));
    let am = serde_json::to_vec_pretty(&json!({ "files": { "manifest.json": digest(OK_MANIFEST.as_bytes()), "../../../x": digest(body.as_bytes()) } })).unwrap();
    let sk = ed25519_dalek::SigningKey::from_bytes(&TEST_SECRET_KEY);
    let sig: String = sk.sign(&am).to_bytes().iter().map(|b| format!("{b:02x}")).collect();
    let gz = flate2::write::GzEncoder::new(File::create(&path).unwrap(), flate2::Compression::default());
    let mut tar = tar::Builder::new(gz);
    raw_entry(&mut tar, b"archive_manifest.json", &am);
    raw_entry(&mut tar, b"signature.sig", sig.as_bytes());
    raw_entry(&mut tar, b"manifest.json", OK_MANIFEST.as_bytes());
    raw_entry(&mut tar, b"..\\..\\..\\x", body.as_bytes());
    tar.into_inner().unwrap().finish().unwrap();
    let res = verify_and_extract_pack(&path, &app, &key(), None);
    let escaped = [app.join("x"), t.path().join("x"), app.join("packs").join("x")].into_iter().find(|p| p.exists());
    assert!(escaped.is_none(), "an entry was written outside the staging folder: {escaped:?}");
    assert!(res.is_err(), "the archive installed: {res:?}");
    assert!(!app.join("packs").join("py").exists(), "nothing was installed");
}

/// Every name the signed manifest lists is held to the same rule as an entry's, so a manifest cannot name a path that
/// climbs out of the pack (`lessons/../../x`), a drive, or a backslash, whatever the archive then holds.
#[test]
fn a_signed_manifest_may_not_list_an_unsafe_path() {
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    for bad in ["lessons/../../x", "a\\b.md", "C:/x", "lessons//x.md", "./x"] {
        let path = signed_archive_of(t.path(), &[("manifest.json", OK_MANIFEST), (bad, "x")], None);
        let err = verify_and_extract_pack(&path, &app, &key(), None).unwrap_err();
        assert!(err.contains("unsafe path"), "{bad}: {err}");
        assert!(!app.join("packs").join("py").exists(), "{bad}: nothing was installed");
    }
}
