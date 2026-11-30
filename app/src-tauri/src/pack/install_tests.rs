//! Tests for pack installation: signature and hash refusals, unsafe archive entries, atomic
//! staging, and an end-to-end install from a real pack directory.

use super::*;
use ed25519_dalek::Signer;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use tempfile::TempDir;
use serde_json::json;

const TEST_SECRET_KEY: [u8; 32] = [42u8; 32];

fn add_raw_tar_entry(tar: &mut tar::Builder<flate2::write::GzEncoder<File>>, name: &[u8], payload: &[u8]) {
    let mut header = tar::Header::new_gnu();
    header.set_size(payload.len() as u64);
    header.as_mut_bytes()[..name.len()].copy_from_slice(name);
    header.set_cksum();
    tar.append(&header, payload).unwrap();
}

#[test]
fn test_public_key_resolution_release_mode_without_key_fails() {
    let res = resolve_trusted_public_key(None, false, None);
    assert!(res.is_err());
    assert!(res.unwrap_err().contains("release build"));
}

#[test]
fn test_public_key_resolution_compile_time_key_success() {
    let sk = ed25519_dalek::SigningKey::from_bytes(&[9u8; 32]);
    let expected_pub = sk.verifying_key().to_bytes();
    let hex_pub = expected_pub.iter().map(|b| format!("{:02x}", b)).collect::<String>();

    let res = resolve_trusted_public_key(Some(&hex_pub), false, None);
    assert_eq!(res.unwrap(), expected_pub);
}

#[test]
fn test_public_key_resolution_debug_mode_dev_key_fallback() {
    let temp = TempDir::new().unwrap();
    let key_path = temp.path().join("pack-signing.key");
    let secret = [11u8; 32];
    let sk = ed25519_dalek::SigningKey::from_bytes(&secret);
    let expected_pub = sk.verifying_key().to_bytes();
    fs::write(&key_path, secret).unwrap();

    let res = resolve_trusted_public_key(None, true, Some(&key_path));
    assert_eq!(res.unwrap(), expected_pub);
}

#[test]
fn test_public_key_resolution_debug_mode_missing_key_fails() {
    let temp = TempDir::new().unwrap();
    let key_path = temp.path().join("nonexistent.key");

    let res = resolve_trusted_public_key(None, true, Some(&key_path));
    assert!(res.is_err());
    assert!(res.unwrap_err().contains("does not exist"));
}

#[test]
fn test_signature_refusal() {
    let temp = TempDir::new().unwrap();
    let archive_path = temp.path().join("invalid.jmpack");
    let file = File::create(&archive_path).unwrap();
    let gz = flate2::write::GzEncoder::new(file, flate2::Compression::default());
    let mut tar = tar::Builder::new(gz);
    let manifest = json!({"files": {"manifest.json": "1234"}}).to_string();
    add_raw_tar_entry(&mut tar, b"archive_manifest.json", manifest.as_bytes());
    add_raw_tar_entry(&mut tar, b"signature.sig", "00".repeat(64).as_bytes());
    tar.into_inner().unwrap().finish().unwrap();

    let test_pub_key = ed25519_dalek::SigningKey::from_bytes(&TEST_SECRET_KEY).verifying_key().to_bytes();
    let res = verify_and_extract_pack(&archive_path, &temp.path().join("app_data"), &PackTrust::single(test_pub_key), None);
    assert!(res.is_err() && res.unwrap_err().contains("Signature verification failed"));
}

#[test]
fn test_hash_refusal() {
    let temp = TempDir::new().unwrap();
    let archive_path = temp.path().join("tampered.jmpack");
    let signing_key = ed25519_dalek::SigningKey::from_bytes(&TEST_SECRET_KEY);
    let pub_key = signing_key.verifying_key().to_bytes();

    let manifest_bytes = json!({"files": {"manifest.json": "aaaa"}}).to_string().into_bytes();
    let sig = signing_key.sign(&manifest_bytes);
    let sig_hex = (0..64).map(|i| format!("{:02x}", sig.to_bytes()[i])).collect::<String>();

    let file = File::create(&archive_path).unwrap();
    let gz = flate2::write::GzEncoder::new(file, flate2::Compression::default());
    let mut tar = tar::Builder::new(gz);
    add_raw_tar_entry(&mut tar, b"archive_manifest.json", &manifest_bytes);
    add_raw_tar_entry(&mut tar, b"signature.sig", sig_hex.as_bytes());
    add_raw_tar_entry(&mut tar, b"manifest.json", b"manifest payload");
    tar.into_inner().unwrap().finish().unwrap();

    let res = verify_and_extract_pack(&archive_path, &temp.path().join("app_data"), &PackTrust::single(pub_key), None);
    assert!(res.is_err() && res.unwrap_err().contains("Checksum mismatch"));
}

#[test]
fn test_disk_space_refusal() {
    let temp = TempDir::new().unwrap();
    let archive_path = temp.path().join("test.jmpack");
    File::create(&archive_path).unwrap();
    let test_pub_key = ed25519_dalek::SigningKey::from_bytes(&TEST_SECRET_KEY).verifying_key().to_bytes();
    let res = verify_and_extract_pack(&archive_path, &temp.path().join("app_data"), &PackTrust::single(test_pub_key), Some(1_000_000_000_000_000));
    assert!(res.is_err() && res.unwrap_err().contains("Insufficient free disk space"));
}

#[test]
fn test_absolute_path_refusal() {
    let temp = TempDir::new().unwrap();
    let archive_path = temp.path().join("abs.jmpack");
    let file = File::create(&archive_path).unwrap();
    let gz = flate2::write::GzEncoder::new(file, flate2::Compression::default());
    let mut tar = tar::Builder::new(gz);
    add_raw_tar_entry(&mut tar, b"/etc/passwd", b"data");
    tar.into_inner().unwrap().finish().unwrap();

    let test_pub_key = ed25519_dalek::SigningKey::from_bytes(&TEST_SECRET_KEY).verifying_key().to_bytes();
    let res = verify_and_extract_pack(&archive_path, &temp.path().join("app_data"), &PackTrust::single(test_pub_key), None);
    assert!(res.is_err() && res.unwrap_err().contains("Absolute path"));
}

#[test]
fn test_dotdot_path_refusal() {
    let temp = TempDir::new().unwrap();
    let archive_path = temp.path().join("dotdot.jmpack");
    let file = File::create(&archive_path).unwrap();
    let gz = flate2::write::GzEncoder::new(file, flate2::Compression::default());
    let mut tar = tar::Builder::new(gz);
    add_raw_tar_entry(&mut tar, b"foo/../bar.txt", b"data");
    tar.into_inner().unwrap().finish().unwrap();

    let test_pub_key = ed25519_dalek::SigningKey::from_bytes(&TEST_SECRET_KEY).verifying_key().to_bytes();
    let res = verify_and_extract_pack(&archive_path, &temp.path().join("app_data"), &PackTrust::single(test_pub_key), None);
    assert!(res.is_err() && res.unwrap_err().contains("component refused"));
}

#[test]
fn test_symlink_refusal() {
    let temp = TempDir::new().unwrap();
    let archive_path = temp.path().join("symlink.jmpack");
    let file = File::create(&archive_path).unwrap();
    let gz = flate2::write::GzEncoder::new(file, flate2::Compression::default());
    let mut tar = tar::Builder::new(gz);
    let mut header = tar::Header::new_gnu();
    header.set_entry_type(tar::EntryType::Symlink);
    header.set_size(0);
    header.set_cksum();
    tar.append_link(&mut header, "link.txt", "/target").unwrap();
    tar.into_inner().unwrap().finish().unwrap();

    let test_pub_key = ed25519_dalek::SigningKey::from_bytes(&TEST_SECRET_KEY).verifying_key().to_bytes();
    let res = verify_and_extract_pack(&archive_path, &temp.path().join("app_data"), &PackTrust::single(test_pub_key), None);
    assert!(res.is_err() && res.unwrap_err().contains("symlink or hard link"));
}

#[test]
fn test_missing_declared_file_refusal() {
    let temp = TempDir::new().unwrap();
    let archive_path = temp.path().join("missing.jmpack");
    let signing_key = ed25519_dalek::SigningKey::from_bytes(&TEST_SECRET_KEY);
    let pub_key = signing_key.verifying_key().to_bytes();

    let manifest_payload = json!({"id": "test-pack", "name": "Test Pack"}).to_string();
    let manifest_hash = format!("{:x}", Sha256::digest(manifest_payload.as_bytes()));
    let files_map = json!({"files": {"manifest.json": manifest_hash, "missing.txt": "bbbb"}});
    let manifest_bytes = serde_json::to_vec_pretty(&files_map).unwrap();
    let sig = signing_key.sign(&manifest_bytes);
    let sig_hex = (0..64).map(|i| format!("{:02x}", sig.to_bytes()[i])).collect::<String>();

    let file = File::create(&archive_path).unwrap();
    let gz = flate2::write::GzEncoder::new(file, flate2::Compression::default());
    let mut tar = tar::Builder::new(gz);
    add_raw_tar_entry(&mut tar, b"archive_manifest.json", &manifest_bytes);
    add_raw_tar_entry(&mut tar, b"signature.sig", sig_hex.as_bytes());
    add_raw_tar_entry(&mut tar, b"manifest.json", manifest_payload.as_bytes());
    tar.into_inner().unwrap().finish().unwrap();

    let res = verify_and_extract_pack(&archive_path, &temp.path().join("app_data"), &PackTrust::single(pub_key), None);
    assert!(res.is_err() && res.unwrap_err().contains("does not contain"));
}

#[test]
fn test_end_to_end_pack_install() {
    let temp = TempDir::new().unwrap();
    let manifest = json!({"id": "test-pack", "name": "Test Pack"}).to_string();
    let files_map = json!({
        "files": {
            "manifest.json": format!("{:x}", Sha256::digest(manifest.as_bytes())),
            "lessons/ch01.md": format!("{:x}", Sha256::digest(b"# Chapter 1")),
            "toolchain/vendor/mycrate/Cargo.toml": format!("{:x}", Sha256::digest(b"[package]\nname=\"mycrate\""))
        }
    });
    let manifest_bytes = serde_json::to_vec_pretty(&files_map).unwrap();
    let signing_key = ed25519_dalek::SigningKey::from_bytes(&TEST_SECRET_KEY);
    let pub_key = signing_key.verifying_key().to_bytes();
    let sig = signing_key.sign(&manifest_bytes);
    let sig_hex = (0..64).map(|i| format!("{:02x}", sig.to_bytes()[i])).collect::<String>();

    let archive_path = temp.path().join("test-pack.jmpack");
    let file = File::create(&archive_path).unwrap();
    let gz = flate2::write::GzEncoder::new(file, flate2::Compression::default());
    let mut tar = tar::Builder::new(gz);

    add_raw_tar_entry(&mut tar, b"archive_manifest.json", &manifest_bytes);
    add_raw_tar_entry(&mut tar, b"signature.sig", sig_hex.as_bytes());
    add_raw_tar_entry(&mut tar, b"manifest.json", manifest.as_bytes());
    add_raw_tar_entry(&mut tar, b"lessons/ch01.md", b"# Chapter 1");
    add_raw_tar_entry(&mut tar, b"toolchain/vendor/mycrate/Cargo.toml", b"[package]\nname=\"mycrate\"");
    tar.into_inner().unwrap().finish().unwrap();

    let app_dir = temp.path().join("app_data");
    let pack_id = verify_and_extract_pack(&archive_path, &app_dir, &PackTrust::single(pub_key), None).unwrap();
    assert_eq!(pack_id, "test-pack");
    assert!(app_dir.join("packs").join("test-pack").join("manifest.json").exists());
    assert!(app_dir.join("packs").join("test-pack").join("lessons").join("ch01.md").exists());
    assert!(app_dir.join("toolchains").join("test-pack").join("vendor").join("mycrate").join("Cargo.toml").exists());
    assert!(app_dir.join("packs").join("index.json").exists());
}

// The installer writes the same index shape as gen-pack-index.py.
#[test]
fn installed_index_has_the_summary_shape() {
    let temp = TempDir::new().unwrap();
    let packs = temp.path().join("packs");
    let write = |dir: &str, manifest: serde_json::Value| {
        std::fs::create_dir_all(packs.join(dir)).unwrap();
        std::fs::write(packs.join(dir).join("manifest.json"), manifest.to_string()).unwrap();
    };
    write("rust-book", serde_json::json!({
        "format": "journeyman-pack/1", "id": "rust-book", "name": "The Rust Book", "version": "1.0.0",
        "counts": {"lessons": 72, "chapters": 111},
        "toolchain": {"kind": "rust", "commands": []},
        "files": {"corpus": "corpus.json"}
    }));
    write("hosty", serde_json::json!({"id": "hosty", "name": "Hosty", "toolchain": {"kind": "quill", "sandbox": {"mode": "host"}}}));
    write("bare", serde_json::json!({"id": "bare", "name": "Bare", "files": {"corpus": "corpus.json"}}));
    std::fs::write(packs.join("bare").join("corpus.json"), "[{},{},{}]").unwrap();
    write("renamed-dir", serde_json::json!({"id": "something-else", "name": "Mismatch"}));
    write("_hidden", serde_json::json!({"id": "_hidden", "name": "Bad id"}));

    update_pack_index(&packs).unwrap();
    let index: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(packs.join("index.json")).unwrap()).unwrap();
    assert_eq!(
        index,
        serde_json::json!({"packs": [
            {"id": "bare", "name": "Bare", "chapters": 3, "toolchain": "none", "sandbox": "confined"},
            {"id": "hosty", "name": "Hosty", "toolchain": "quill", "sandbox": "host"},
            {"id": "rust-book", "name": "The Rust Book", "version": "1.0.0", "lessons": 72, "chapters": 111, "toolchain": "rust", "sandbox": "confined"}
        ]})
    );
}

// An id the workspace would refuse is refused at install.
#[test]
fn install_refuses_an_id_the_workspace_would_refuse() {
    for bad in ["_x", ".", "a b", "a:b", ""] {
        let temp = TempDir::new().unwrap();
        let staging_pack = temp.path().join("pack");
        let staging_vendor = temp.path().join("vendor");
        std::fs::create_dir_all(&staging_pack).unwrap();
        std::fs::create_dir_all(&staging_vendor).unwrap();
        std::fs::write(
            staging_pack.join("manifest.json"),
            serde_json::json!({"id": bad, "name": "x"}).to_string(),
        )
        .unwrap();
        let err = super::install::move_staging_to_destination(&staging_pack, &staging_vendor, temp.path())
            .unwrap_err();
        assert!(err.contains("Invalid pack ID"), "{bad}: {err}");
    }
}

#[test]
#[ignore]
fn test_real_pack_install_mac() {
    // JOURNEYMAN_PACK_ARCHIVE names a .jmpack made by the pack repository's tools/build-pack-archive.py and signed
    // with the key this build trusts. If unset, skips the integration test gracefully with an explicit notice.
    let archive_env = match std::env::var("JOURNEYMAN_PACK_ARCHIVE") {
        Ok(v) if !v.trim().is_empty() => v,
        _ => {
            println!("Skipping test_real_pack_install_mac: JOURNEYMAN_PACK_ARCHIVE environment variable is not set");
            return;
        }
    };
    let temp = TempDir::new().unwrap();
    let out_jmpack = std::path::PathBuf::from(archive_env);
    let app_dir = temp.path().join("app_data");
    let pub_key = get_trusted_public_key().expect("Failed to get trusted public key");
    let pack_id = verify_and_extract_pack(&out_jmpack, &app_dir, &PackTrust::single(pub_key), None).unwrap();
    println!("INSTALLED PACK ID: {}", pack_id);
    assert!(app_dir.join("packs").join(&pack_id).join("manifest.json").exists());

    // Assert vendored crate sources exist after installation and contain trpl/Cargo.toml v0.3.0
    let vendor_dir = app_dir.join("toolchains").join(&pack_id).join("vendor");
    assert!(vendor_dir.exists(), "Vendor destination directory does not exist: {}", vendor_dir.display());

    let trpl_cargo = vendor_dir.join("trpl").join("Cargo.toml");
    assert!(trpl_cargo.exists(), "trpl/Cargo.toml missing in vendor dir: {}", trpl_cargo.display());

    let trpl_content = std::fs::read_to_string(&trpl_cargo).unwrap();
    assert!(
        trpl_content.contains("version = \"0.3.0\""),
        "Expected trpl/Cargo.toml to specify version = \"0.3.0\", got:\n{}",
        trpl_content
    );

    assert!(app_dir.join("packs").join("index.json").exists());
}

// ---------------------------------------------------------------------------------------------------------------
// The hybrid: bundled seeds, versions, requires_app, kept versions and rollback (2026-10-20).

/// A signed archive of a one-lesson pack at `version`, optionally needing `requires_app`, with or without the `pack`
/// block in the signed manifest (archives before 2026-10-20 had none).
pub(super) fn signed_pack(dir: &std::path::Path, file: &str, id: &str, version: &str, requires_app: Option<&str>, with_info: bool) -> std::path::PathBuf {
    let mut extra = json!({});
    if let Some(r) = requires_app {
        extra["requires_app"] = json!(r);
    }
    build_pack(dir, file, id, version, &TEST_SECRET_KEY, extra, with_info, Tamper::None)
}

/// Which one byte of a signed archive to change after signing.
#[derive(Clone, Copy, PartialEq)]
enum Tamper {
    None,
    /// A byte of a pack file, so its digest no longer matches the signed manifest.
    Lesson,
    /// A byte of the signed manifest itself, so the signature no longer verifies.
    Manifest,
}

/// [`signed_pack`] with the signing key, extra `manifest.json` fields and a tampering chosen.
#[allow(clippy::too_many_arguments)]
fn build_pack(
    dir: &std::path::Path,
    file: &str,
    id: &str,
    version: &str,
    secret: &[u8; 32],
    extra: serde_json::Value,
    with_info: bool,
    tamper: Tamper,
) -> std::path::PathBuf {
    let mut manifest = json!({"id": id, "name": format!("Pack {id}"), "version": version});
    for (k, v) in extra.as_object().unwrap() {
        manifest[k] = v.clone();
    }
    let requires_app = manifest.get("requires_app").cloned();
    let manifest = manifest.to_string();
    let lesson = format!("# lesson of {version}");
    let digest = |b: &[u8]| format!("{:x}", Sha256::digest(b));
    let mut am = json!({"files": {"manifest.json": digest(manifest.as_bytes()), "lessons/one.md": digest(lesson.as_bytes())}});
    if with_info {
        am["pack"] = json!({"id": id, "version": version, "requires_app": requires_app});
    }
    let mut am = serde_json::to_vec_pretty(&am).unwrap();
    let sk = ed25519_dalek::SigningKey::from_bytes(secret);
    let sig: String = sk.sign(&am).to_bytes().iter().map(|b| format!("{b:02x}")).collect();
    let mut lesson = lesson.into_bytes();
    match tamper {
        Tamper::None => {}
        Tamper::Lesson => *lesson.last_mut().unwrap() ^= 1,
        // One hex digit inside the signed manifest (a digest or the version), so it still parses but no longer verifies.
        Tamper::Manifest => {
            let at = am.iter().rposition(|b| b.is_ascii_hexdigit()).unwrap();
            am[at] = if am[at] == b'0' { b'1' } else { b'0' };
        }
    }
    let path = dir.join(file);
    let gz = flate2::write::GzEncoder::new(File::create(&path).unwrap(), flate2::Compression::default());
    let mut tar = tar::Builder::new(gz);
    add_raw_tar_entry(&mut tar, b"archive_manifest.json", &am);
    add_raw_tar_entry(&mut tar, b"signature.sig", sig.as_bytes());
    add_raw_tar_entry(&mut tar, b"manifest.json", manifest.as_bytes());
    add_raw_tar_entry(&mut tar, b"lessons/one.md", &lesson);
    tar.into_inner().unwrap().finish().unwrap();
    path
}

pub(super) fn test_key() -> PackTrust {
    PackTrust::single(ed25519_dalek::SigningKey::from_bytes(&TEST_SECRET_KEY).verifying_key().to_bytes())
}

pub(super) fn lesson_text(app: &std::path::Path, id: &str) -> String {
    fs::read_to_string(app.join("packs").join(id).join("lessons").join("one.md")).unwrap()
}

#[test]
fn archive_pack_info_comes_from_the_signed_manifest_or_the_archive() {
    let t = TempDir::new().unwrap();
    let new = signed_pack(t.path(), "a.jmpack", "py", "1.0.0", Some("0.1.0"), true);
    let old = signed_pack(t.path(), "b.jmpack", "py", "1.0.0", None, false);
    let a = read_archive_pack_info(&new, &test_key()).unwrap();
    assert_eq!((a.id.as_str(), a.version.as_deref(), a.requires_app.as_deref()), ("py", Some("1.0.0"), Some("0.1.0")));
    assert_eq!(read_archive_pack_info(&old, &test_key()).unwrap().version.as_deref(), Some("1.0.0"));
    assert!(read_archive_pack_info(&new, &PackTrust::single([7u8; 32])).is_err(), "another key does not verify");
}

#[test]
fn a_pack_too_new_for_the_app_is_refused_and_the_installed_one_kept() {
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let ok = signed_pack(t.path(), "ok.jmpack", "py", "1.0.0", None, true);
    let too_new = signed_pack(t.path(), "new.jmpack", "py", "2.0.0", Some("9.0.0"), true);
    verify_and_extract_pack_for_app(&ok, &app, &test_key(), Some(0), Some("1.0.0")).unwrap();
    let err = verify_and_extract_pack_for_app(&too_new, &app, &test_key(), Some(0), Some("1.0.0")).unwrap_err();
    assert!(err.contains("needs Journeyman 9.0.0 or newer"), "{err}");
    assert_eq!(installed_pack_version(&app, "py").as_deref(), Some("1.0.0"));
}

#[test]
fn an_install_keeps_the_previous_version_and_rollback_swaps_both_ways() {
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let v1 = signed_pack(t.path(), "v1.jmpack", "py", "1.0.0", None, true);
    let v2 = signed_pack(t.path(), "v2.jmpack", "py", "1.1.0", None, true);
    verify_and_extract_pack_for_app(&v1, &app, &test_key(), Some(0), Some("1.0.0")).unwrap();
    assert!(rollback_pack_in(&app, "py", &test_key(), None).unwrap_err().contains("no earlier version"));
    assert_eq!(previous_pack_version_in(&app, "py"), None);
    verify_and_extract_pack_for_app(&v2, &app, &test_key(), Some(0), Some("1.0.0")).unwrap();
    assert_eq!(lesson_text(&app, "py"), "# lesson of 1.1.0");
    assert_eq!(previous_pack_version_in(&app, "py").as_deref(), Some("1.0.0"));
    assert_eq!(rollback_pack_in(&app, "py", &test_key(), None).unwrap(), "1.0.0");
    assert_eq!(previous_pack_version_in(&app, "py").as_deref(), Some("1.1.0"));
    assert_eq!(lesson_text(&app, "py"), "# lesson of 1.0.0");
    assert_eq!(rollback_pack_in(&app, "py", &test_key(), None).unwrap(), "1.1.0");
    let index = fs::read_to_string(app.join("packs").join("index.json")).unwrap();
    assert!(index.contains("\"1.1.0\"") && !index.contains(".previous"), "{index}");
    assert!(rollback_pack_in(&app, "../etc", &test_key(), None).is_err());
}

#[test]
fn seeds_install_once_upgrade_older_installs_and_respect_a_rollback() {
    let t = TempDir::new().unwrap();
    let (app, seeds) = (t.path().join("app"), t.path().join("seed-packs"));
    fs::create_dir_all(&seeds).unwrap();
    signed_pack(&seeds, "py.jmpack", "py", "1.0.0+20261017.aaaaaaa", None, true);
    fs::write(seeds.join("broken.jmpack"), b"not an archive").unwrap();
    let first = super::seed::apply_seeds(&seeds, &app, &test_key(), "1.0.0");
    let result = |o: &[super::seed::SeedOutcome], a: &str| o.iter().find(|x| x.archive == a).unwrap().result.clone();
    assert_eq!(result(&first, "py.jmpack"), "installed");
    assert_eq!(result(&first, "broken.jmpack"), "failed");
    assert_eq!(result(&super::seed::apply_seeds(&seeds, &app, &test_key(), "1.0.0"), "py.jmpack"), "applied-before");

    // A newer app's seed replaces the older install; a learner's rollback then stays rolled back.
    signed_pack(&seeds, "py.jmpack", "py", "1.0.0+20261020.bbbbbbb", None, true);
    assert_eq!(result(&super::seed::apply_seeds(&seeds, &app, &test_key(), "1.0.0"), "py.jmpack"), "installed");
    rollback_pack_in(&app, "py", &test_key(), None).unwrap();
    assert_eq!(result(&super::seed::apply_seeds(&seeds, &app, &test_key(), "1.0.0"), "py.jmpack"), "applied-before");
    assert_eq!(installed_pack_version(&app, "py").as_deref(), Some("1.0.0+20261017.aaaaaaa"));

    // A pack installed or updated past the seed is never replaced by the older seed.
    let t2 = TempDir::new().unwrap();
    let app2 = t2.path().join("app");
    let newer = signed_pack(t2.path(), "n.jmpack", "py", "2.0.0", None, true);
    verify_and_extract_pack_for_app(&newer, &app2, &test_key(), Some(0), Some("1.0.0")).unwrap();
    assert_eq!(result(&super::seed::apply_seeds(&seeds, &app2, &test_key(), "1.0.0"), "py.jmpack"), "current");
    assert_eq!(installed_pack_version(&app2, "py").as_deref(), Some("2.0.0"));

    // A seed this app is too old for is skipped, not installed.
    let t3 = TempDir::new().unwrap();
    let s3 = t3.path().join("seeds");
    fs::create_dir_all(&s3).unwrap();
    signed_pack(&s3, "py.jmpack", "py", "3.0.0", Some("5.0.0"), true);
    assert_eq!(result(&super::seed::apply_seeds(&s3, &t3.path().join("app"), &test_key(), "1.0.0"), "py.jmpack"), "too-new");
}

#[test]
fn concurrent_installs_of_one_pack_leave_one_whole_pack() {
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let archives: Vec<_> = (0..6).map(|i| signed_pack(t.path(), &format!("v{i}.jmpack"), "py", &format!("1.0.{i}"), None, true)).collect();
    std::thread::scope(|s| {
        for a in &archives {
            let app = app.clone();
            s.spawn(move || verify_and_extract_pack_for_app(a, &app, &test_key(), Some(0), Some("1.0.0")).unwrap());
        }
    });
    let v = installed_pack_version(&app, "py").unwrap();
    assert_eq!(lesson_text(&app, "py"), format!("# lesson of {v}"));
    let leftovers: Vec<_> = fs::read_dir(app.join("packs")).unwrap().flatten()
        .map(|e| e.file_name().to_string_lossy().to_string()).filter(|n| n.starts_with(".staging")).collect();
    assert!(leftovers.is_empty(), "{leftovers:?}");
}

#[test]
fn a_downloaded_update_must_be_the_promised_signed_newer_version() {
    use super::update::{install_downloaded, Latest, LatestArchive};
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let v1 = signed_pack(t.path(), "v1.jmpack", "py", "1.0.0", None, true);
    let v2 = signed_pack(t.path(), "v2.jmpack", "py", "1.1.0", None, true);
    verify_and_extract_pack_for_app(&v1, &app, &test_key(), Some(0), Some("1.0.0")).unwrap();
    let digest = |p: &std::path::Path| format!("{:x}", Sha256::digest(fs::read(p).unwrap()));
    let listing = |v: &str, sha: String| Latest { id: "py".into(), version: v.into(), requires_app: None, archive: LatestArchive { url: "https://x".into(), sha256: sha, size: None } };
    // Wrong checksum, wrong promised version, and a downgrade are all refused.
    assert!(install_downloaded(&v2, &digest(&v2), &listing("1.1.0", "ab".into()), &app, &test_key(), "1.0.0").unwrap_err().contains("checksum"));
    assert!(install_downloaded(&v2, &digest(&v2), &listing("1.2.0", digest(&v2)), &app, &test_key(), "1.0.0").unwrap_err().contains("not the version"));
    assert!(install_downloaded(&v1, &digest(&v1), &listing("1.0.0", digest(&v1)), &app, &test_key(), "1.0.0").unwrap_err().contains("not newer"));
    install_downloaded(&v2, &digest(&v2), &listing("1.1.0", digest(&v2)), &app, &test_key(), "1.0.0").unwrap();
    assert_eq!(installed_pack_version(&app, "py").as_deref(), Some("1.1.0"));
}

/// An archive that does not begin with its manifest and signature is refused at its first entry, before anything is
/// read whole: a first entry of gigabytes used to be read into memory before the signature was checked.
#[test]
fn an_archive_is_refused_at_a_first_entry_that_is_not_its_manifest() {
    let t = TempDir::new().unwrap();
    let path = t.path().join("bomb.jmpack");
    let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(File::create(&path).unwrap(), flate2::Compression::fast()));
    let mut header = tar::Header::new_gnu();
    header.set_size(64 * 1024 * 1024);
    header.set_mode(0o644);
    header.set_cksum();
    tar.append_data(&mut header, "lessons/huge.md", std::io::Read::take(std::io::repeat(0), 64 * 1024 * 1024)).unwrap();
    tar.into_inner().unwrap().finish().unwrap();
    let started = std::time::Instant::now();
    let err = read_archive_pack_info(&path, &test_key()).unwrap_err();
    assert!(err.contains("does not begin with its manifest"), "{err}");
    assert!(started.elapsed() < std::time::Duration::from_secs(2));
}

/// After a crash: a pack held in a rollback's swap or only in its kept version is restored, half-extracted staging
/// and partial downloads are removed, and a name carrying this process's id (work in progress) is left alone.
#[test]
fn an_interrupted_install_or_rollback_is_put_right_at_the_next_start() {
    let t = TempDir::new().unwrap();
    let app = t.path();
    let packs = app.join("packs");
    let manifest = |dir: &std::path::Path, id: &str, v: &str| {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join("manifest.json"), format!(r#"{{"id":"{id}","name":"{id}","version":"{v}"}}"#)).unwrap();
    };
    manifest(&packs.join(".rollback_1_2_3"), "py", "1.1.0"); // py is missing: its current version is here
    manifest(&packs.join(".previous").join("rs"), "rs", "2.0.0"); // rs is missing: only its kept version is left
    manifest(&packs.join("go"), "go", "1.0.0");
    manifest(&packs.join(".rollback_9_9_9"), "go", "0.9.0"); // go is present: this swap is a leftover
    fs::create_dir_all(packs.join(".staging_extract_4_5_6")).unwrap();
    fs::write(packs.join(".download-py_7_8_9.jmpack"), b"partial").unwrap();
    let ours = packs.join(format!(".download-py_{}_1_1.jmpack", std::process::id()));
    fs::write(&ours, b"in progress").unwrap();
    fs::create_dir_all(app.join("toolchains").join("py").join(".vendor_swap_1_1_1")).unwrap();

    let notes = recover_interrupted(app);
    assert_eq!(installed_pack_version(app, "py").as_deref(), Some("1.1.0"), "{notes:?}");
    assert_eq!(installed_pack_version(app, "rs").as_deref(), Some("2.0.0"), "{notes:?}");
    assert_eq!(installed_pack_version(app, "go").as_deref(), Some("1.0.0"));
    assert!(!packs.join(".rollback_9_9_9").exists() && !packs.join(".staging_extract_4_5_6").exists());
    assert!(!packs.join(".download-py_7_8_9.jmpack").exists());
    assert!(ours.exists(), "this process's own download is in use");
    assert!(app.join("toolchains").join("py").join("vendor").exists(), "the vendored sources came back");
    let index = fs::read_to_string(packs.join("index.json")).unwrap();
    assert!(index.contains("\"py\"") && index.contains("\"rs\""), "{index}");
}

/// The dev key file is read as the archiver writes and reads it: 32 raw bytes untouched (even one ending in a
/// newline byte), or 64 hex characters with a trailing newline.
#[test]
fn the_dev_key_file_reads_raw_and_hex_forms() {
    let t = TempDir::new().unwrap();
    let path = t.path().join("pack-signing.key");
    let mut raw = [7u8; 32];
    raw[31] = b'\n';
    fs::write(&path, raw).unwrap();
    let from_raw = resolve_trusted_public_key(None, true, Some(&path)).unwrap();
    fs::write(&path, format!("{}\n", raw.iter().map(|b| format!("{b:02x}")).collect::<String>())).unwrap();
    assert_eq!(resolve_trusted_public_key(None, true, Some(&path)).unwrap(), from_raw);
    fs::write(&path, b"short").unwrap();
    assert!(resolve_trusted_public_key(None, true, Some(&path)).is_err());
}

#[test]
fn the_unpacked_size_is_the_sum_of_the_entry_sizes() {
    let t = TempDir::new().unwrap();
    let pack = signed_pack(t.path(), "s.jmpack", "py", "1.0.0", None, true);
    // The two files of the pack, the signed manifest and the signature are all counted.
    let size = unpacked_size(&pack).unwrap();
    assert!(size > "# lesson of 1.0.0".len() as u64 + 100, "{size}");
    assert!(unpacked_size(&t.path().join("missing.jmpack")).is_err());
}

#[test]
fn the_space_a_pack_needs_is_its_size_plus_a_margin_and_is_refused_in_plain_words() {
    // A 3 GB pack on a disk with 2 GB free: the flat 50 MB floor would have let it start.
    let msg = crate::platform::shortfall_message("this pack", 3_000_000_000, 2_000_000_000).unwrap();
    assert!(msg.starts_with("There is not enough free disk space for this pack"), "{msg}");
    assert!(crate::platform::shortfall_message("this pack", 1_000, 2_000_000_000).is_none());
}

// ---------------------------------------------------------------------------------------------------------------
// Key compromise: more than one trusted key, revocation by key and by digest, minimum
// versions, applied at install, at the start of a run, and when going back to a kept version.

/// The key a rotation moves to: a second test key, never a real one.
const NEXT_SECRET_KEY: [u8; 32] = [43u8; 32];

fn pub_of(secret: &[u8; 32]) -> [u8; 32] {
    ed25519_dalek::SigningKey::from_bytes(secret).verifying_key().to_bytes()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn revoking(keys: &[[u8; 32]], digests: &[String], floors: &[(&str, &str)]) -> Revocations {
    Revocations {
        format: super::trust::REVOCATIONS_FORMAT.into(),
        revoked_keys: keys.iter().map(|k| super::trust::RevokedKey { key: hex(k), reason: None }).collect(),
        revoked_digests: digests.iter().map(|d| super::trust::RevokedDigest { digest: d.clone(), ..Default::default() }).collect(),
        min_pack_versions: floors.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect(),
    }
}

/// The digest a revocation names for the version in `dir`, read from the signature its install kept.
fn kept_digest(dir: &std::path::Path) -> String {
    super::trust::manifest_digest(&fs::read(dir.join(SIGNED_DIR).join("archive_manifest.json")).unwrap())
}

#[test]
fn a_pack_with_one_byte_changed_is_refused_and_the_installed_one_kept() {
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let ok = signed_pack(t.path(), "ok.jmpack", "py", "1.0.0", None, true);
    verify_and_extract_pack_for_app(&ok, &app, &test_key(), Some(0), Some("1.0.0")).unwrap();

    let lesson = build_pack(t.path(), "l.jmpack", "py", "1.1.0", &TEST_SECRET_KEY, json!({}), true, Tamper::Lesson);
    let err = verify_and_extract_pack_for_app(&lesson, &app, &test_key(), Some(0), Some("1.0.0")).unwrap_err();
    assert!(err.contains("Checksum mismatch"), "{err}");

    let manifest = build_pack(t.path(), "m.jmpack", "py", "1.1.0", &TEST_SECRET_KEY, json!({}), true, Tamper::Manifest);
    let err = verify_and_extract_pack_for_app(&manifest, &app, &test_key(), Some(0), Some("1.0.0")).unwrap_err();
    assert!(err.contains("Signature verification failed"), "{err}");
    assert!(read_archive_pack_info(&manifest, &test_key()).is_err(), "the seed and update paths refuse it too");

    assert_eq!(lesson_text(&app, "py"), "# lesson of 1.0.0");
}

#[test]
fn a_pack_signed_by_an_unknown_key_is_refused() {
    let t = TempDir::new().unwrap();
    let foreign = build_pack(t.path(), "f.jmpack", "py", "1.0.0", &[5u8; 32], json!({}), true, Tamper::None);
    let err = verify_and_extract_pack_for_app(&foreign, &t.path().join("app"), &test_key(), Some(0), Some("1.0.0")).unwrap_err();
    assert!(err.contains("not signed by a key this app trusts"), "{err}");
    assert!(installed_pack_version(&t.path().join("app"), "py").is_none());
}

#[test]
fn a_pack_signed_by_the_next_key_installs_during_a_rotation() {
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let by_current = signed_pack(t.path(), "v1.jmpack", "py", "1.0.0", None, true);
    let by_next = build_pack(t.path(), "v2.jmpack", "py", "1.1.0", &NEXT_SECRET_KEY, json!({}), true, Tamper::None);

    // The release before the switch: the current key compiled in, the next key beside it.
    let rotating = resolve_pack_trust(pub_of(&TEST_SECRET_KEY), Some(&hex(&pub_of(&NEXT_SECRET_KEY))), Revocations::default()).unwrap();
    verify_and_extract_pack_for_app(&by_current, &app, &rotating, Some(0), Some("1.0.0")).unwrap();
    verify_and_extract_pack_for_app(&by_next, &app, &rotating, Some(0), Some("1.0.0")).unwrap();
    assert_eq!(lesson_text(&app, "py"), "# lesson of 1.1.0");
    // Going back to the version signed by the current key still works while both are trusted.
    assert_eq!(rollback_pack_in(&app, "py", &rotating, None).unwrap(), "1.0.0");
    assert_eq!(rollback_pack_in(&app, "py", &rotating, None).unwrap(), "1.1.0");

    // Without the next key the same archive is foreign; a malformed next key is an error, never ignored.
    let err = verify_and_extract_pack_for_app(&by_next, &t.path().join("other"), &test_key(), Some(0), None).unwrap_err();
    assert!(err.contains("not signed by a key this app trusts"), "{err}");
    assert!(resolve_pack_trust(pub_of(&TEST_SECRET_KEY), Some("abcd"), Revocations::default()).is_err());
}

#[test]
fn a_revoked_key_is_refused_at_install_at_load_and_on_going_back() {
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let (old, new) = (pub_of(&TEST_SECRET_KEY), pub_of(&NEXT_SECRET_KEY));
    let both = PackTrust::new(vec![old, new], Revocations::default()).unwrap();
    let v1 = signed_pack(t.path(), "v1.jmpack", "py", "1.0.0", None, true);
    let v2 = build_pack(t.path(), "v2.jmpack", "py", "1.1.0", &NEXT_SECRET_KEY, json!({}), true, Tamper::None);
    verify_and_extract_pack_for_app(&v1, &app, &both, Some(0), Some("1.0.0")).unwrap();
    verify_and_extract_pack_for_app(&v2, &app, &both, Some(0), Some("1.0.0")).unwrap();

    // The old key is compromised: the next app release revokes it, even though it is still configured.
    let revoked = PackTrust::new(vec![old, new], revoking(&[old], &[], &[])).unwrap();
    let err = verify_and_extract_pack_for_app(&v1, &t.path().join("fresh"), &revoked, Some(0), None).unwrap_err();
    assert!(err.contains("revoked key"), "install: {err}");

    // Going back to the version signed with the revoked key is refused, the Library is not offered it, and the
    // installed version stays.
    let err = rollback_pack_in(&app, "py", &revoked, None).unwrap_err();
    assert!(err.contains("revoked key"), "rollback: {err}");
    assert!(rollback_refusal(&app, "py", &revoked, None).is_some());
    assert_eq!(lesson_text(&app, "py"), "# lesson of 1.1.0");
    assert_eq!(previous_pack_version_in(&app, "py").as_deref(), Some("1.0.0"), "kept, not deleted");

    // At load: a pack installed under the revoked key is moved aside at the start of the run and leaves the index.
    let app2 = t.path().join("app2");
    verify_and_extract_pack_for_app(&v1, &app2, &both, Some(0), None).unwrap();
    assert!(refuse_untrusted_installed(&app2, &both, None).is_empty(), "a trusted pack is left alone");
    let notes = refuse_untrusted_installed(&app2, &revoked, None);
    assert!(notes.len() == 1 && notes[0].contains("revoked key"), "{notes:?}");
    assert!(installed_pack_version(&app2, "py").is_none());
    assert!(!fs::read_to_string(app2.join("packs").join("index.json")).unwrap().contains("\"py\""));
    assert_eq!(fs::read_dir(app2.join("packs").join(".refused")).unwrap().count(), 1, "moved aside, not deleted");
}

#[test]
fn a_revoked_digest_is_refused_at_install_at_load_and_on_going_back() {
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let v1 = signed_pack(t.path(), "v1.jmpack", "py", "1.0.0", None, true);
    let v2 = signed_pack(t.path(), "v2.jmpack", "py", "1.1.0", None, true);
    verify_and_extract_pack_for_app(&v1, &app, &test_key(), Some(0), Some("1.0.0")).unwrap();
    let v1_digest = kept_digest(&app.join("packs").join("py"));
    verify_and_extract_pack_for_app(&v2, &app, &test_key(), Some(0), Some("1.0.0")).unwrap();
    assert_eq!(kept_digest(&app.join("packs").join(".previous").join("py")), v1_digest);

    let withdrawn = PackTrust::new(vec![pub_of(&TEST_SECRET_KEY)], revoking(&[], &[v1_digest], &[])).unwrap();
    let err = rollback_pack_in(&app, "py", &withdrawn, None).unwrap_err();
    assert!(err.contains("withdrawn"), "rollback: {err}");
    assert_eq!(lesson_text(&app, "py"), "# lesson of 1.1.0");
    assert!(refuse_untrusted_installed(&app, &withdrawn, None).is_empty(), "1.1.0 is not withdrawn");

    let err = verify_and_extract_pack_for_app(&v1, &t.path().join("fresh"), &withdrawn, Some(0), None).unwrap_err();
    assert!(err.contains("withdrawn"), "install: {err}");

    // At load: an install of the withdrawn version is refused at the next start.
    let app2 = t.path().join("app2");
    verify_and_extract_pack_for_app(&v1, &app2, &test_key(), Some(0), None).unwrap();
    assert!(refuse_untrusted_installed(&app2, &withdrawn, None)[0].contains("withdrawn"));
    assert!(installed_pack_version(&app2, "py").is_none());
}

#[test]
fn a_version_below_the_minimum_is_refused_at_install_and_on_going_back() {
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let v1 = signed_pack(t.path(), "v1.jmpack", "py", "1.0.0", None, true);
    let v2 = signed_pack(t.path(), "v2.jmpack", "py", "1.1.0", None, true);
    verify_and_extract_pack_for_app(&v1, &app, &test_key(), Some(0), None).unwrap();
    verify_and_extract_pack_for_app(&v2, &app, &test_key(), Some(0), None).unwrap();

    // This app's own minimum (revocations.json `min_pack_versions`).
    let floored = PackTrust::new(vec![pub_of(&TEST_SECRET_KEY)], revoking(&[], &[], &[("py", "1.1.0")])).unwrap();
    let err = rollback_pack_in(&app, "py", &floored, None).unwrap_err();
    assert!(err.contains("older than 1.1.0"), "{err}");
    assert_eq!(lesson_text(&app, "py"), "# lesson of 1.1.0");
    let err = verify_and_extract_pack_for_app(&v1, &t.path().join("fresh"), &floored, Some(0), None).unwrap_err();
    assert!(err.contains("older than 1.1.0"), "{err}");

    // The pack's own minimum: 1.2.0 declares nothing below 1.1.0 may come back, so neither going back to the kept
    // 1.0.0 nor installing it from a file is allowed, and 1.1.0 still is.
    let app2 = t.path().join("app2");
    let v3 = build_pack(t.path(), "v3.jmpack", "py", "1.2.0", &TEST_SECRET_KEY, json!({"min_pack_version": "1.1.0"}), true, Tamper::None);
    verify_and_extract_pack_for_app(&v1, &app2, &test_key(), Some(0), None).unwrap();
    verify_and_extract_pack_for_app(&v3, &app2, &test_key(), Some(0), None).unwrap();
    let err = rollback_pack_in(&app2, "py", &test_key(), None).unwrap_err();
    assert!(err.contains("older than 1.1.0"), "{err}");
    let err = verify_and_extract_pack_for_app(&v1, &app2, &test_key(), Some(0), None).unwrap_err();
    assert!(err.contains("older than 1.1.0"), "{err}");
    verify_and_extract_pack_for_app(&v2, &app2, &test_key(), Some(0), None).unwrap();
}

#[test]
fn a_kept_version_this_app_is_too_old_for_is_not_gone_back_to() {
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let needs_new = signed_pack(t.path(), "v1.jmpack", "py", "1.0.0", Some("2.0.0"), true);
    let v2 = signed_pack(t.path(), "v2.jmpack", "py", "1.1.0", None, true);
    verify_and_extract_pack_for_app(&needs_new, &app, &test_key(), Some(0), Some("2.0.0")).unwrap();
    verify_and_extract_pack_for_app(&v2, &app, &test_key(), Some(0), Some("2.0.0")).unwrap();
    let err = rollback_pack_in(&app, "py", &test_key(), Some("1.0.0")).unwrap_err();
    assert!(err.contains("needs Journeyman 2.0.0 or newer"), "{err}");
}

#[test]
fn a_pack_that_keeps_no_signature_is_refused_at_load_and_its_seed_goes_back_in() {
    let t = TempDir::new().unwrap();
    let (app, seeds) = (t.path().join("app"), t.path().join("seed-packs"));
    fs::create_dir_all(&seeds).unwrap();
    signed_pack(&seeds, "py.jmpack", "py", "1.0.0", None, true);
    let result = |o: &[super::seed::SeedOutcome]| o[0].result.clone();
    assert_eq!(result(&super::seed::apply_seeds(&seeds, &app, &test_key(), "1.0.0")), "installed");
    let pack = app.join("packs").join("py");
    assert!(pack.join(SIGNED_DIR).join("signature.sig").is_file());

    // A copy whose manifest was edited after the install, or whose kept signature is gone, fails closed.
    fs::write(pack.join("manifest.json"), r#"{"id":"py","name":"Pack py","version":"9.9.9"}"#).unwrap();
    assert!(check_installed_pack(&pack, &test_key(), None, None).unwrap_err().contains("does not match its signature"));
    fs::remove_dir_all(pack.join(SIGNED_DIR)).unwrap();
    assert!(check_installed_pack(&pack, &test_key(), None, None).unwrap_err().contains("keeps no signature"));
    assert_eq!(refuse_untrusted_installed(&app, &test_key(), None).len(), 1);
    assert_eq!(result(&super::seed::apply_seeds(&seeds, &app, &test_key(), "1.0.0")), "installed", "the seed goes back in");
    assert!(check_installed_pack(&app.join("packs").join("py"), &test_key(), None, None).is_ok());
}

#[test]
fn an_archive_may_not_carry_the_installers_signature_folder() {
    let t = TempDir::new().unwrap();
    let path = t.path().join("sneaky.jmpack");
    let manifest = r#"{"id":"py","name":"py","version":"1.0.0"}"#;
    let fake = b"forged";
    let digest = |b: &[u8]| format!("{:x}", Sha256::digest(b));
    let am = serde_json::to_vec(&json!({"files": {"manifest.json": digest(manifest.as_bytes()), ".jmsig/signature.sig": digest(fake)}})).unwrap();
    let sig = hex(&ed25519_dalek::SigningKey::from_bytes(&TEST_SECRET_KEY).sign(&am).to_bytes());
    let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(File::create(&path).unwrap(), flate2::Compression::default()));
    add_raw_tar_entry(&mut tar, b"archive_manifest.json", &am);
    add_raw_tar_entry(&mut tar, b"signature.sig", sig.as_bytes());
    add_raw_tar_entry(&mut tar, b"manifest.json", manifest.as_bytes());
    add_raw_tar_entry(&mut tar, b".jmsig/signature.sig", fake);
    tar.into_inner().unwrap().finish().unwrap();
    let err = verify_and_extract_pack_for_app(&path, &t.path().join("app"), &test_key(), Some(0), None).unwrap_err();
    assert!(err.contains("keeps for itself"), "{err}");
}

#[test]
fn an_update_and_a_rollback_keep_the_learners_activation() {
    // The 2026-10-28 fix for activation.json: it lived in the installed pack's folder, and an update moved
    // that folder aside without it, relocking a paid pack. It now lives outside every pack's folder
    // (`activations/<id>.json`), so an update and a rollback leave it exactly as it was.
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let v1 = signed_pack(t.path(), "v1.jmpack", "py", "1.0.0", None, true);
    let v2 = signed_pack(t.path(), "v2.jmpack", "py", "1.1.0", None, true);
    verify_and_extract_pack_for_app(&v1, &app, &test_key(), Some(0), Some("1.0.0")).unwrap();
    let activation = r#"{"pack_id":"py","license_key":"KEY-1","activated_at":"2026-10-30T00:00:00Z"}"#;
    let path = activation_path(&app, "py").unwrap();
    assert_eq!(path, app.join("activations").join("py.json"));
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, activation).unwrap();
    verify_and_extract_pack_for_app(&v2, &app, &test_key(), Some(0), Some("1.0.0")).unwrap();
    assert_eq!(lesson_text(&app, "py"), "# lesson of 1.1.0");
    assert_eq!(fs::read_to_string(&path).unwrap(), activation);
    assert_eq!(rollback_pack_in(&app, "py", &test_key(), None).unwrap(), "1.0.0");
    assert_eq!(fs::read_to_string(&path).unwrap(), activation);
    // Nothing is copied into a pack's folder either.
    assert!(!app.join("packs").join("py").join("activation.json").exists());
    assert!(!app.join("packs").join(".previous").join("py").join("activation.json").exists());
    // A pack never activated has no activation, and installs as before.
    let t2 = TempDir::new().unwrap();
    let app2 = t2.path().join("app");
    verify_and_extract_pack_for_app(&v1, &app2, &test_key(), Some(0), Some("1.0.0")).unwrap();
    verify_and_extract_pack_for_app(&v2, &app2, &test_key(), Some(0), Some("1.0.0")).unwrap();
    assert!(!activation_path(&app2, "py").unwrap().exists());
    assert!(!app2.join("packs").join("py").join("activation.json").exists());
    // An id that is not a plain pack id names no file.
    assert_eq!(activation_path(&app, "../py"), None);
}


#[test]
fn a_downloaded_update_checksum_is_compared_without_regard_to_case_and_the_apps_minimum_is_enforced() {
    use super::update::{install_downloaded, Latest, LatestArchive};
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    let needs_new_app = signed_pack(t.path(), "n.jmpack", "py", "1.0.0", Some("9.0.0"), true);
    let ok = signed_pack(t.path(), "ok.jmpack", "py", "1.0.0", None, true);
    let digest = |p: &std::path::Path| format!("{:x}", Sha256::digest(fs::read(p).unwrap()));
    let listing = |v: &str, sha: String| Latest { id: "py".into(), version: v.into(), requires_app: None, archive: LatestArchive { url: "https://x".into(), sha256: sha, size: None } };
    // The signed manifest's own requirement stops a pack this app is too old for, whatever the listing says.
    assert!(install_downloaded(&needs_new_app, &digest(&needs_new_app), &listing("1.0.0", digest(&needs_new_app)), &app, &test_key(), "1.0.0").is_err());
    assert_eq!(installed_pack_version(&app, "py"), None, "nothing was installed");
    // A listing may write the checksum in capitals.
    install_downloaded(&ok, &digest(&ok), &listing("1.0.0", digest(&ok).to_uppercase()), &app, &test_key(), "1.0.0").unwrap();
    assert_eq!(installed_pack_version(&app, "py").as_deref(), Some("1.0.0"));
    // A key that did not sign the archive refuses it even with a matching checksum.
    let t2 = TempDir::new().unwrap();
    let stranger = PackTrust::single([7u8; 32]);
    assert!(install_downloaded(&ok, &digest(&ok), &listing("1.0.0", digest(&ok)), &t2.path().join("app"), &stranger, "1.0.0").is_err());
}

#[test]
fn only_archives_that_verify_name_a_bundled_pack() {
    let t = TempDir::new().unwrap();
    let seeds = t.path().join("seed-packs");
    fs::create_dir_all(&seeds).unwrap();
    signed_pack(&seeds, "py.jmpack", "py", "1.0.0", None, true);
    fs::write(seeds.join("broken.jmpack"), b"not an archive").unwrap();
    fs::write(seeds.join("notes.txt"), b"ignored").unwrap();
    let ids = super::seed::seed_pack_ids(&seeds, &test_key());
    assert_eq!(ids.into_iter().collect::<Vec<_>>(), vec!["py".to_string()]);
    assert!(super::seed::seed_pack_ids(&seeds, &PackTrust::single([7u8; 32])).is_empty(), "another key verifies nothing");
    assert!(super::seed::seed_pack_ids(&t.path().join("absent"), &test_key()).is_empty());
}

#[test]
fn a_seed_that_fails_verification_installs_nothing_and_records_nothing() {
    let t = TempDir::new().unwrap();
    let (app, seeds) = (t.path().join("app"), t.path().join("seed-packs"));
    fs::create_dir_all(&seeds).unwrap();
    signed_pack(&seeds, "py.jmpack", "py", "1.0.0", None, true);
    let out = super::seed::apply_seeds(&seeds, &app, &PackTrust::single([7u8; 32]), "1.0.0");
    assert_eq!(out.len(), 1);
    assert_eq!(out[0].result, "failed");
    assert_eq!(installed_pack_version(&app, "py"), None);
    let applied = fs::read_to_string(app.join("packs").join(".seeds.json")).unwrap_or_default();
    assert!(!applied.contains("py"), "a failed seed is not remembered as applied: {applied}");
}
