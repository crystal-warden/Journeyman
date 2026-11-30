//! Pack archive verification and atomic installation.
//!
//! A buyer downloads a `.jmpack` file holding pack curriculum and vendored crate sources.
//! This module verifies the Ed25519 signature over the archive's SHA-256 manifest, verifies
//! every file digest, checks available disk space, extracts atomically into app data (`packs/<id>/`
//! and `toolchains/<id>/vendor`), and updates `packs/index.json` so the Library UI presents it.

use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use tar::Archive;
use tauri::Manager;

pub use super::trust::{PackTrust, Revocations};

/// Resolves the trusted Ed25519 public key for verifying packs and unlock files.
///
/// Compile-time configuration `JOURNEYMAN_PACK_PUBKEY` takes precedence via `option_env!`.
/// In debug builds (`cfg!(debug_assertions)`), if no compile-time key is set,
/// falls back to reading the developer's local dev key at `~/.config/journeyman/pack-signing.key`.
/// In release builds (`not(debug_assertions)`), if no compile-time key is set,
/// installation and unlock file verification are refused.
pub fn get_trusted_public_key() -> Result<[u8; 32], String> {
    let compile_time_key = option_env!("JOURNEYMAN_PACK_PUBKEY");
    let is_debug = cfg!(debug_assertions);
    // HOME, or USERPROFILE on Windows (which seldom sets HOME): where the archiver's Python `~` resolves too.
    let home_dir = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from);
    let dev_key_path = home_dir.map(|h| h.join(".config").join("journeyman").join("pack-signing.key"));

    resolve_trusted_public_key(compile_time_key, is_debug, dev_key_path.as_deref())
}

pub fn resolve_trusted_public_key(
    compile_time_key: Option<&str>,
    is_debug: bool,
    dev_key_path: Option<&Path>,
) -> Result<[u8; 32], String> {
    if let Some(key_str) = compile_time_key {
        let trimmed = key_str.trim();
        if !trimmed.is_empty() {
            let bytes = decode_hex(trimmed)
                .map_err(|e| format!("Invalid JOURNEYMAN_PACK_PUBKEY compile-time key hex: {}", e))?;
            if bytes.len() != 32 {
                return Err(format!(
                    "JOURNEYMAN_PACK_PUBKEY compile-time key must be 32 bytes (64 hex characters), got {} bytes",
                    bytes.len()
                ));
            }
            let mut key = [0u8; 32];
            key.copy_from_slice(&bytes);
            return Ok(key);
        }
    }

    if !is_debug {
        return Err(
            "No trusted pack signing public key configured (JOURNEYMAN_PACK_PUBKEY compile-time key missing in release build)".into(),
        );
    }

    // Debug build fallback: read developer's local pack-signing.key
    let path = dev_key_path.ok_or_else(|| "Cannot determine home directory for dev pack signing key".to_string())?;
    if !path.exists() {
        return Err(format!(
            "No JOURNEYMAN_PACK_PUBKEY configured and dev key file does not exist at {}",
            path.display()
        ));
    }

    let raw = fs::read(path).map_err(|e| format!("Failed to read dev key file at {}: {}", path.display(), e))?;
    // 32 raw bytes as they are (never trimmed: a raw key may end in a byte that looks like whitespace), or 64 hex
    // characters with any surrounding whitespace (the archiver writes hex and a newline), as the archiver reads it.
    let secret_bytes = if raw.len() == 32 {
        raw
    } else {
        let s = std::str::from_utf8(&raw).map_err(|_| "Dev key file hex is not valid UTF-8")?.trim();
        if s.len() != 64 {
            return Err(format!("Unexpected key length ({}) in dev key file at {}", raw.len(), path.display()));
        }
        decode_hex(s).map_err(|e| format!("Invalid hex in dev key file: {}", e))?
    };

    if secret_bytes.len() != 32 {
        return Err(format!("Dev key secret must be 32 bytes, got {}", secret_bytes.len()));
    }

    let secret_array: [u8; 32] = secret_bytes.try_into().unwrap();
    let signing_key = ed25519_dalek::SigningKey::from_bytes(&secret_array);
    Ok(signing_key.verifying_key().to_bytes())
}

/// The keys and revocations every pack install, load and rollback is checked against: the current key
/// (`JOURNEYMAN_PACK_PUBKEY`, or the dev key in a debug build, as [`get_trusted_public_key`]), the next key during a
/// rotation (`JOURNEYMAN_PACK_PUBKEY_NEXT`, optional), and the compiled revocation list (`trust.rs`).
pub fn get_pack_trust() -> Result<PackTrust, String> {
    let current = get_trusted_public_key()?;
    resolve_pack_trust(current, option_env!("JOURNEYMAN_PACK_PUBKEY_NEXT"), Revocations::compiled()?)
}

/// [`get_pack_trust`] with its inputs given, so the rule is tested. A next key that is set but malformed is an error,
/// never silently dropped: a rotation that does not take would strand learners at the switch.
pub fn resolve_pack_trust(current: [u8; 32], next: Option<&str>, revocations: Revocations) -> Result<PackTrust, String> {
    let mut keys = vec![current];
    if let Some(next) = next.map(str::trim).filter(|s| !s.is_empty()) {
        let bytes = decode_hex(next).map_err(|e| format!("Invalid JOURNEYMAN_PACK_PUBKEY_NEXT hex: {e}"))?;
        let key: [u8; 32] = bytes
            .try_into()
            .map_err(|b: Vec<u8>| format!("JOURNEYMAN_PACK_PUBKEY_NEXT must be 32 bytes (64 hex characters), got {} bytes", b.len()))?;
        keys.push(key);
    }
    PackTrust::new(keys, revocations)
}

/// The pack's own copy of what it was installed from: the signed `archive_manifest.json` and its `signature.sig`, kept
/// in this folder inside the installed pack so a later run (or a rollback to it) can check the signature and the
/// revocation list again. An archive may not carry this folder itself.
pub const SIGNED_DIR: &str = ".jmsig";

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct ManifestFormat {
    pub files: BTreeMap<String, String>,
    /// The pack this archive holds, inside the signed manifest so a reader learns it from the archive's first two
    /// entries without unpacking (the bundled seed's "is this newer?" check). Absent in archives built before
    /// 2026-10-20; readers then fall back to the archive's `manifest.json`.
    #[serde(default)]
    pub pack: Option<ArchivePackInfo>,
}

/// What the signed archive manifest says about its pack.
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct ArchivePackInfo {
    pub id: String,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub requires_app: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PackManifest {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub version: Option<String>,
    /// The oldest Journeyman that can run this pack (`pack::version::app_satisfies`).
    #[serde(default)]
    pub requires_app: Option<String>,
    /// The oldest version of this pack that may be installed or gone back to once this version is installed: a pack
    /// release that fixes a flaw names the last flawed version's successor here, so the Library's "Go back to
    /// version" cannot restore the flaw (`trust::PackTrust::check_version`).
    #[serde(default)]
    pub min_pack_version: Option<String>,
}

/// A signed archive manifest that verified, with the bytes and signature it verified from (kept beside the installed
/// pack, [`SIGNED_DIR`]) and the digest a revocation would name.
#[derive(Debug, Clone)]
pub struct VerifiedManifest {
    pub manifest: ManifestFormat,
    pub bytes: Vec<u8>,
    pub sig_hex: String,
    pub digest: String,
}

/// Every install (a learner's file, the bundled seed, an update, a rollback) and every removal runs under this lock:
/// two at once could interleave the swap of one pack's directory, or rewrite `packs/index.json` over each other.
pub(crate) static INSTALL_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// The folder in app data that keeps the learner's pack activations, one `<id>.json` each. It is outside every pack's
/// folder: an activation is the learner's, not the publication's, so installing, updating, going back or removing a
/// pack never moves or deletes it, and reinstalling a pack they bought finds it unlocked (`licensing.rs`).
pub const ACTIVATIONS_DIR: &str = "activations";

/// `activations/<id>.json`, or `None` for an id that is not a plain pack id.
pub fn activation_path(app_data_dir: &Path, pack_id: &str) -> Option<PathBuf> {
    crate::workspace::valid_pack_id(pack_id).then(|| app_data_dir.join(ACTIVATIONS_DIR).join(format!("{pack_id}.json")))
}

/// A staging name no other install in this process or another can share.
pub(crate) fn staging_name(prefix: &str) -> String {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.subsec_nanos()).unwrap_or(0);
    format!("{prefix}_{}_{n}_{nanos}", std::process::id())
}

pub(crate) fn decode_hex(hex: &str) -> Result<Vec<u8>, String> {
    // Slicing two bytes at a time is only safe on ASCII: an odd length, or a character of several bytes, used to panic.
    if hex.len() % 2 != 0 || !hex.is_ascii() {
        return Err("Hex string has odd length or is not hex".into());
    }
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).map_err(|e| e.to_string()))
        .collect()
}

pub use crate::platform::get_available_disk_space;
use crate::platform::ensure_free_space;

fn validate_archive_entry(entry: &tar::Entry<'_, impl Read>) -> Result<String, String> {
    let header = entry.header();
    let entry_type = header.entry_type();
    if entry_type.is_symlink() || entry_type.is_hard_link() {
        return Err("Archive entry is a symlink or hard link, which is refused".into());
    }
    if !entry_type.is_file() && !entry_type.is_dir() {
        return Err("Archive entry is not a regular file or directory".into());
    }
    let path_buf = entry.path().map_err(|e| format!("Invalid entry path: {}", e))?;
    let original = path_buf.to_string_lossy();
    // The name is checked as it is used: with `\` read as `/`, then joined to the staging folder. On Unix `..\..\x`
    // is one plain component, so checking the original path's components let it climb out once normalized. A
    // directory entry may end in `/`.
    let path_str = original.replace('\\', "/");
    let checked = if entry_type.is_dir() { path_str.trim_end_matches('/') } else { path_str.as_str() };
    if path_buf.is_absolute() || original.starts_with('/') || original.starts_with('\\') || checked.starts_with('/') {
        return Err(format!("Absolute path in archive entry refused: {}", original));
    }
    if !crate::toolchain::rel_path_segments_ok(checked) {
        return Err(format!("Archive entry path with an unsafe component refused (a '..', '.' or empty segment, a drive or a backslash): {}", original));
    }
    Ok(path_str)
}

/// The most an archive's manifest or signature may be. A manifest lists a sha256 per file: a pack of 100,000 files
/// is about 10 MB.
const MAX_MANIFEST_BYTES: u64 = 32 * 1024 * 1024;

fn read_and_verify_manifest(archive_path: &Path, trust: &PackTrust) -> Result<VerifiedManifest, String> {
    let file = File::open(archive_path).map_err(|e| format!("Failed to open archive: {}", e))?;
    let gz = GzDecoder::new(file);
    let mut archive = Archive::new(gz);

    let mut manifest_bytes = None;
    let mut sig_hex = None;

    // The archiver writes the manifest and the signature first. Only those two are read, and only up to a cap, before
    // anything is verified: reading every entry whole let an unsigned archive whose first entry was gigabytes of zeros
    // exhaust memory before its signature was ever checked.
    for entry_res in archive.entries().map_err(|e| format!("Failed to read archive entries: {}", e))? {
        let entry = entry_res.map_err(|e| format!("Invalid archive entry: {}", e))?;
        let path = validate_archive_entry(&entry)?;
        if entry.header().entry_type().is_dir() {
            continue;
        }
        if path != "archive_manifest.json" && path != "signature.sig" {
            return Err("Pack archive does not begin with its manifest and signature".into());
        }
        let mut data = Vec::new();
        entry.take(MAX_MANIFEST_BYTES + 1).read_to_end(&mut data).map_err(|e| format!("Failed reading entry data: {}", e))?;
        if data.len() as u64 > MAX_MANIFEST_BYTES {
            return Err(format!("Pack archive's {path} is larger than a manifest can be"));
        }
        if path == "archive_manifest.json" {
            manifest_bytes = Some(data);
        } else if path == "signature.sig" {
            sig_hex = Some(String::from_utf8_lossy(&data).trim().to_string());
        }

        if manifest_bytes.is_some() && sig_hex.is_some() {
            break;
        }
    }

    let mb = manifest_bytes.ok_or("Pack archive missing archive_manifest.json")?;
    let sh = sig_hex.ok_or("Pack archive missing signature.sig")?;

    verify_manifest_signature(mb, sh, trust)
}

/// Verify a signed manifest under `trust` (a trusted key that is not revoked, a digest that is not revoked), then parse
/// it.
fn verify_manifest_signature(manifest_bytes: Vec<u8>, sig_hex: String, trust: &PackTrust) -> Result<VerifiedManifest, String> {
    let digest = trust.verify(&manifest_bytes, &sig_hex)?;
    let manifest: ManifestFormat = serde_json::from_slice(&manifest_bytes).map_err(|e| format!("Failed parsing archive manifest: {}", e))?;
    // Every name the signed manifest lists is held to the rule an entry's name is: a signed manifest that names a path
    // out of the pack is refused before anything is unpacked.
    if let Some(bad) = manifest.files.keys().find(|k| !crate::toolchain::rel_path_segments_ok(k)) {
        return Err(format!("The pack's signed manifest lists an unsafe path, so it is refused: {bad:?}"));
    }
    Ok(VerifiedManifest { manifest, bytes: manifest_bytes, sig_hex, digest })
}

struct StagingGuard<'a>(&'a Path);
impl<'a> Drop for StagingGuard<'a> {
    fn drop(&mut self) {
        if self.0.exists() {
            let _ = fs::remove_dir_all(self.0);
        }
    }
}

fn stream_write_entry(
    mut entry: tar::Entry<'_, impl Read>,
    out_file: &Path,
    expected_hash: &str,
    path: &str,
) -> Result<(), String> {
    use std::io::Write;
    if let Some(parent) = out_file.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating directory {}: {}", parent.display(), e))?;
    }
    let mut out = File::create(out_file).map_err(|e| format!("Failed creating file {}: {}", out_file.display(), e))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 65536];

    loop {
        let n = entry.read(&mut buffer).map_err(|e| format!("Failed reading entry payload '{}': {}", path, e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
        out.write_all(&buffer[..n]).map_err(|e| format!("Failed writing file payload '{}': {}", path, e))?;
    }
    out.flush().map_err(|e| format!("Failed flushing file '{}': {}", path, e))?;

    let actual_hash = crate::encoding::hex(&hasher.finalize());
    if actual_hash.to_lowercase() != expected_hash.to_lowercase() {
        return Err(format!(
            "Checksum mismatch for file '{}': expected {}, got {}",
            path, expected_hash, actual_hash
        ));
    }
    Ok(())
}

/// How many bytes the archive's files take once unpacked: the sizes in the entry headers, summed.
pub(crate) fn unpacked_size(archive_path: &Path) -> Result<u64, String> {
    let file = File::open(archive_path).map_err(|e| format!("Failed to open archive: {}", e))?;
    let mut archive = Archive::new(GzDecoder::new(file));
    let mut total: u64 = 0;
    for entry_res in archive.entries().map_err(|e| format!("Failed to read archive entries: {}", e))? {
        let entry = entry_res.map_err(|e| format!("Invalid archive entry: {}", e))?;
        total = total.saturating_add(entry.header().size().unwrap_or(0));
    }
    Ok(total)
}

fn stream_unpack_files(
    archive_path: &Path,
    staging_pack: &Path,
    staging_vendor: &Path,
    manifest: &ManifestFormat,
) -> Result<(), String> {
    let file = File::open(archive_path).map_err(|e| format!("Failed to open archive: {}", e))?;
    let gz = GzDecoder::new(file);
    let mut archive = Archive::new(gz);

    let mut extracted_files = std::collections::BTreeSet::new();
    // Names compared without case: on macOS and Windows two names that differ only in case are one file, so the second
    // would silently replace the first (and `.JMSIG` would be the folder the installer keeps for itself).
    let mut seen_folded = std::collections::BTreeSet::new();

    for entry_res in archive.entries().map_err(|e| format!("Failed to read archive entries: {}", e))? {
        let entry = entry_res.map_err(|e| format!("Invalid archive entry: {}", e))?;
        let path = validate_archive_entry(&entry)?;
        if entry.header().entry_type().is_dir() || path == "archive_manifest.json" || path == "signature.sig" {
            continue;
        }
        let folded = path.to_lowercase();
        if folded == SIGNED_DIR || folded.starts_with(&format!("{SIGNED_DIR}/")) {
            return Err(format!("Archive entry '{}' is in the folder the installer keeps for itself", path));
        }
        if !seen_folded.insert(folded) {
            return Err(format!("Archive entry '{}' names the same file as another entry (names differing only in case are one file on some systems)", path));
        }

        let expected_hash = manifest
            .files
            .get(&path)
            .ok_or_else(|| format!("File '{}' not in manifest", path))?;

        let out_file = if let Some(vendored) = path.strip_prefix("toolchain/vendor/") {
            staging_vendor.join(vendored)
        } else {
            staging_pack.join(&path)
        };

        stream_write_entry(entry, &out_file, expected_hash, &path)?;
        extracted_files.insert(path);
    }

    for declared in manifest.files.keys() {
        if !extracted_files.contains(declared) {
            return Err(format!(
                "Signed manifest declares file '{}' which the archive does not contain",
                declared
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn move_staging_to_destination(
    staging_pack: &Path,
    staging_vendor: &Path,
    app_data_dir: &Path,
) -> Result<String, String> {
    move_staging_for_app(staging_pack, staging_vendor, app_data_dir, None)
}

/// As [`move_staging_to_destination`], refusing a pack that needs a newer app than `app_version` (when given). The
/// pack it replaces is kept as `packs/.previous/<id>` (and its vendored sources as `toolchains/<id>/.previous-vendor`)
/// for [`rollback_pack_in`]; one previous version is kept.
pub(crate) fn move_staging_for_app(
    staging_pack: &Path,
    staging_vendor: &Path,
    app_data_dir: &Path,
    app_version: Option<&str>,
) -> Result<String, String> {
    let pack_manifest_path = staging_pack.join("manifest.json");
    let pack_data = fs::read(&pack_manifest_path)
        .map_err(|_| "Missing manifest.json in extracted pack".to_string())?;
    let pack_manifest: PackManifest = serde_json::from_slice(&pack_data)
        .map_err(|e| format!("Invalid manifest.json: {}", e))?;
    let pack_id = pack_manifest.id;
    // The same rule the workspace applies (`valid_pack_id`), so a pack that installs is never then
    // refused a workspace.
    if !crate::workspace::valid_pack_id(&pack_id) {
        return Err(format!("Invalid pack ID in manifest: {:?}", pack_id));
    }
    if let Some(app_version) = app_version {
        if !super::version::app_satisfies(pack_manifest.requires_app.as_deref(), app_version) {
            return Err(super::version::too_old_message(
                &pack_manifest.name,
                pack_manifest.requires_app.as_deref().unwrap_or("?"),
                app_version,
            ));
        }
    }

    let pack_dest = app_data_dir.join("packs").join(&pack_id);
    let vendor_dest = app_data_dir.join("toolchains").join(&pack_id).join("vendor");

    let previous = app_data_dir.join("packs").join(".previous").join(&pack_id);
    if pack_dest.exists() {
        if previous.exists() {
            fs::remove_dir_all(&previous).map_err(|e| format!("Failed removing the older kept version: {}", e))?;
        }
        if let Some(parent) = previous.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed creating the kept-versions dir: {}", e))?;
        }
        fs::rename(&pack_dest, &previous).map_err(|e| format!("Failed keeping the installed version: {}", e))?;
    }
    if let Err(e) = fs::rename(staging_pack, &pack_dest) {
        // Put the installed version back rather than leave the learner with no pack.
        if previous.exists() && !pack_dest.exists() {
            let _ = fs::rename(&previous, &pack_dest);
        }
        return Err(format!("Failed moving pack to destination: {}", e));
    }
    // The learner's activation is not in the pack's folder (`ACTIVATIONS_DIR`), so setting a version aside leaves it
    // in place and an update never relocks a pack they bought.

    if fs::read_dir(staging_vendor).map(|mut d| d.next().is_some()).unwrap_or(false) {
        if let Some(parent) = vendor_dest.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed creating parent for vendor dir: {}", e))?;
        }
        if vendor_dest.exists() {
            let kept = vendor_dest.with_file_name(".previous-vendor");
            if kept.exists() {
                fs::remove_dir_all(&kept).map_err(|e| format!("Failed removing the older kept sources: {}", e))?;
            }
            fs::rename(&vendor_dest, &kept).map_err(|e| format!("Failed keeping the installed sources: {}", e))?;
        }
        fs::rename(staging_vendor, &vendor_dest).map_err(|e| format!("Failed moving vendor to destination: {}", e))?;
    }
    Ok(pack_id)
}

/// Streams entries from the `.jmpack` archive into staging directories while computing SHA-256 digests.
///
/// Evaluates each file's digest against `archive_manifest.json` during write, avoiding buffering
/// archive contents in memory. On mismatch or failure, deletes the staging directory.
fn stream_extract_and_install_pack(
    archive_path: &Path,
    app_data_dir: &Path,
    verified: &VerifiedManifest,
    trust: &PackTrust,
    app_version: Option<&str>,
) -> Result<String, String> {
    let staging_root = app_data_dir.join("packs").join(format!(".{}", staging_name("staging_extract")));
    if staging_root.exists() {
        let _ = fs::remove_dir_all(&staging_root);
    }
    let guard = StagingGuard(&staging_root);

    let staging_pack = staging_root.join("pack");
    let staging_vendor = staging_root.join("vendor");
    fs::create_dir_all(&staging_pack).map_err(|e| format!("Failed creating staging pack directory: {}", e))?;
    fs::create_dir_all(&staging_vendor).map_err(|e| format!("Failed creating staging vendor directory: {}", e))?;

    stream_unpack_files(archive_path, &staging_pack, &staging_vendor, &verified.manifest)?;
    // The version floor: this app's minimum for the pack, and the minimum the installed version declares.
    let staged: PackManifest = serde_json::from_slice(
        &fs::read(staging_pack.join("manifest.json")).map_err(|_| "Missing manifest.json in extracted pack".to_string())?,
    )
    .map_err(|e| format!("Invalid manifest.json: {}", e))?;
    // The signed manifest's `pack` block is what the seed and update checks read; manifest.json is what is installed.
    // They must say the same, or "newer than the installed one" would be judged on one pack and installed as another.
    if let Some(info) = &verified.manifest.pack {
        let some = |s: &Option<String>| s.as_deref().map(str::trim).filter(|v| !v.is_empty()).map(str::to_string);
        if info.id != staged.id || some(&info.version) != some(&staged.version) || some(&info.requires_app) != some(&staged.requires_app) {
            return Err("The pack's signed manifest and its manifest.json name different packs or versions, so it is refused".into());
        }
    }
    let installed_floor = crate::workspace::valid_pack_id(&staged.id)
        .then(|| read_pack_manifest(&app_data_dir.join("packs").join(&staged.id)))
        .flatten()
        .and_then(|m| m.min_pack_version);
    trust.check_version(&staged.id, staged.version.as_deref(), installed_floor.as_deref())?;
    write_signed_copy(&staging_pack, verified)?;
    let pack_id = move_staging_for_app(&staging_pack, &staging_vendor, app_data_dir, app_version)?;

    let _ = fs::remove_dir_all(&staging_root);
    std::mem::forget(guard);

    Ok(pack_id)
}

pub fn verify_and_extract_pack(
    archive_path: &Path,
    app_data_dir: &Path,
    trust: &PackTrust,
    min_free_space: Option<u64>,
) -> Result<String, String> {
    verify_and_extract_pack_for_app(archive_path, app_data_dir, trust, min_free_space, None)
}

/// Verify, check the pack runs on `app_version` (when given), and install, under the install lock.
pub fn verify_and_extract_pack_for_app(
    archive_path: &Path,
    app_data_dir: &Path,
    trust: &PackTrust,
    min_free_space: Option<u64>,
    app_version: Option<&str>,
) -> Result<String, String> {
    // A regular file only, checked before the install lock is taken and the file opened: a named pipe or a device
    // (the path comes from the webview) would block the open, and with it every later install behind the lock.
    match fs::metadata(archive_path) {
        Ok(meta) if meta.is_file() => {}
        Ok(_) => return Err(format!("{} is not a file", archive_path.display())),
        Err(_) => return Err(format!("Archive file not found: {}", archive_path.display())),
    }
    let _lock = INSTALL_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let target_dir = app_data_dir.join("packs");
    fs::create_dir_all(&target_dir).map_err(|e| format!("Failed to create packs dir: {}", e))?;
    if let Ok(avail) = get_available_disk_space(&target_dir) {
        let required = min_free_space.unwrap_or(50 * 1024 * 1024);
        if avail < required {
            return Err(format!(
                "Insufficient free disk space (available {} MB, required {} MB)",
                avail / (1024 * 1024),
                required / (1024 * 1024)
            ));
        }
    }
    let verified = read_and_verify_manifest(archive_path, trust)?;
    // The flat floor above cannot know a large pack; its own size can. Read after the signature, so an unsigned
    // archive is never walked.
    ensure_free_space(&target_dir, "this pack", unpacked_size(archive_path)?)?;
    let pack_id = stream_extract_and_install_pack(archive_path, app_data_dir, &verified, trust, app_version)?;
    update_pack_index(&target_dir)?;
    Ok(pack_id)
}

fn read_pack_manifest_value(dir: &Path) -> Option<serde_json::Value> {
    if !dir.is_dir() { return None; }
    let m_path = dir.join("manifest.json");
    let data = fs::read_to_string(m_path).ok()?;
    serde_json::from_str(&data).ok()
}

fn read_pack_manifest(dir: &Path) -> Option<PackManifest> {
    serde_json::from_value(read_pack_manifest_value(dir)?).ok()
}

/// Keep the signed manifest and its signature inside the staged pack ([`SIGNED_DIR`]).
fn write_signed_copy(staging_pack: &Path, verified: &VerifiedManifest) -> Result<(), String> {
    let dir = staging_pack.join(SIGNED_DIR);
    fs::create_dir_all(&dir).map_err(|e| format!("Failed keeping the pack's signature: {e}"))?;
    fs::write(dir.join("archive_manifest.json"), &verified.bytes).map_err(|e| format!("Failed keeping the pack's signature: {e}"))?;
    fs::write(dir.join("signature.sig"), &verified.sig_hex).map_err(|e| format!("Failed keeping the pack's signature: {e}"))
}

/// Check an installed (or kept) pack folder as an install would check its archive: the signature it was installed
/// with verifies under `trust` and is not revoked, its `manifest.json` is the one that signature covers, its version
/// is not below this app's minimum or `declared_floor`, and (with `app_version`) this app is new enough for it. A
/// folder without a kept signature (installed before signatures were kept, or put there by hand) fails closed.
pub fn check_installed_pack(
    dir: &Path,
    trust: &PackTrust,
    declared_floor: Option<&str>,
    app_version: Option<&str>,
) -> Result<PackManifest, String> {
    let signed = dir.join(SIGNED_DIR);
    let (bytes, sig) = match (fs::read(signed.join("archive_manifest.json")), fs::read_to_string(signed.join("signature.sig"))) {
        (Ok(b), Ok(s)) => (b, s.trim().to_string()),
        _ => return Err("This copy of the pack keeps no signature to check, so it is refused. Install the pack again.".into()),
    };
    let verified = verify_manifest_signature(bytes, sig, trust)?;
    let manifest_bytes = fs::read(dir.join("manifest.json")).map_err(|_| "Missing manifest.json in the pack".to_string())?;
    let expected = verified.manifest.files.get("manifest.json").ok_or("The signed manifest lists no manifest.json")?;
    if crate::encoding::sha256_hex_of_bytes(&manifest_bytes) != expected.to_lowercase() {
        return Err("This copy of the pack does not match its signature, so it is refused. Install the pack again.".into());
    }
    let m: PackManifest = serde_json::from_slice(&manifest_bytes).map_err(|e| format!("Invalid manifest.json: {}", e))?;
    trust.check_version(&m.id, m.version.as_deref(), declared_floor)?;
    if let Some(app_version) = app_version {
        if !super::version::app_satisfies(m.requires_app.as_deref(), app_version) {
            return Err(super::version::too_old_message(&m.name, m.requires_app.as_deref().unwrap_or("?"), app_version));
        }
    }
    Ok(m)
}

/// At the start of a run, before any pack is listed: every installed pack is checked again ([`check_installed_pack`]),
/// so a key or version revoked by this app release reaches packs installed before it. A pack that fails is moved
/// aside to `packs/.refused/` (never deleted), drops out of `packs/index.json`, and can no longer be served. Returns
/// what it refused, for the log.
pub fn refuse_untrusted_installed(app_data_dir: &Path, trust: &PackTrust, app_version: Option<&str>) -> Vec<String> {
    let _lock = INSTALL_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let packs = app_data_dir.join("packs");
    let mut refused = Vec::new();
    let mut dirs: Vec<PathBuf> = fs::read_dir(&packs).map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect()).unwrap_or_default();
    dirs.sort();
    for dir in dirs {
        let Some(id) = dir.file_name().and_then(|n| n.to_str()).map(str::to_string) else { continue };
        if id.starts_with('.') || !crate::workspace::valid_pack_id(&id) || !dir.join("manifest.json").is_file() {
            continue;
        }
        let Err(why) = check_installed_pack(&dir, trust, None, app_version) else { continue };
        let aside = packs.join(".refused").join(staging_name(&id));
        let moved = fs::create_dir_all(packs.join(".refused")).and_then(|_| fs::rename(&dir, &aside));
        match moved {
            Ok(()) => refused.push(format!("refused {id}: {why}")),
            Err(e) => refused.push(format!("refused {id} but could not move it aside ({e}): {why}")),
        }
    }
    if !refused.is_empty() {
        let _ = update_pack_index(&packs);
    }
    refused
}

/// Why going back to the kept version of `pack_id` is refused, or `None` when it is allowed: the kept copy must pass
/// [`check_installed_pack`], including the minimum the installed (newer) version declares.
pub fn rollback_refusal(app_data_dir: &Path, pack_id: &str, trust: &PackTrust, app_version: Option<&str>) -> Option<String> {
    let packs = app_data_dir.join("packs");
    let floor = read_pack_manifest(&packs.join(pack_id)).and_then(|m| m.min_pack_version);
    check_installed_pack(&packs.join(".previous").join(pack_id), trust, floor.as_deref(), app_version).err()
}

/// One `packs/index.json` entry, in the one shape both writers use (this and
/// `scripts/gen-pack-index.py`; `InstalledPack` in `content/packLoader.ts` reads it):
/// `{id, name, version?, description?, lessons?, chapters?, toolchain}` with `toolchain` the kind
/// string (`"none"` when absent). `None` for a directory that is not a loadable pack: no manifest, an
/// id that is not a valid pack id, or a manifest whose `id` differs from its directory name (the
/// loader fetches by directory, progress keys off `manifest.id`; they must agree).
pub fn pack_index_entry(dir: &Path) -> Option<serde_json::Value> {
    let manifest = read_pack_manifest_value(dir)?;
    let dir_name = dir.file_name()?.to_str()?;
    if !crate::workspace::valid_pack_id(dir_name) || dir_name.starts_with('.') {
        return None;
    }
    if manifest.get("id").and_then(|v| v.as_str()) != Some(dir_name) {
        log::warn!("packs: {dir_name}/manifest.json declares a different id; not listed");
        return None;
    }
    let str_field = |k: &str| manifest.get(k).and_then(|v| v.as_str()).filter(|v| !v.is_empty());
    let mut entry = serde_json::Map::new();
    entry.insert("id".into(), dir_name.into());
    entry.insert("name".into(), str_field("name").unwrap_or(dir_name).into());
    if let Some(v) = str_field("version") { entry.insert("version".into(), v.into()); }
    if let Some(v) = str_field("description") { entry.insert("description".into(), v.into()); }
    if let Some(v) = str_field("requires_app") { entry.insert("requires_app".into(), v.into()); }
    let count = |k: &str| manifest.get("counts").and_then(|c| c.get(k)).and_then(|v| v.as_u64());
    if let Some(n) = count("lessons") { entry.insert("lessons".into(), n.into()); }
    let chapters = count("chapters").or_else(|| {
        let corpus = manifest.get("files")?.get("corpus")?.as_str()?;
        if !crate::toolchain::pack_rel_path_ok(corpus) { return None; }
        let text = fs::read_to_string(dir.join(corpus)).ok()?;
        serde_json::from_str::<Vec<serde_json::Value>>(&text).ok().map(|v| v.len() as u64)
    });
    if let Some(n) = chapters { entry.insert("chapters".into(), n.into()); }
    let kind = manifest
        .get("toolchain")
        .and_then(|t| t.get("kind"))
        .and_then(|k| k.as_str())
        .unwrap_or("none");
    entry.insert("toolchain".into(), kind.into());
    let host = manifest.get("toolchain").and_then(|t| t.get("sandbox")).and_then(|s| s.get("mode")).and_then(|m| m.as_str()) == Some("host");
    entry.insert("sandbox".into(), if host { "host" } else { "confined" }.into());
    Some(serde_json::Value::Object(entry))
}

pub fn update_pack_index(packs_dir: &Path) -> Result<(), String> {
    let mut dirs: Vec<PathBuf> = fs::read_dir(packs_dir)
        .map(|entries| entries.flatten().map(|e| e.path()).collect())
        .unwrap_or_default();
    dirs.sort();
    let installed_packs: Vec<serde_json::Value> = dirs.iter().filter_map(|d| pack_index_entry(d)).collect();
    let index_file = packs_dir.join("index.json");
    let index_json = serde_json::json!({ "packs": installed_packs });
    let content = serde_json::to_string_pretty(&index_json).map_err(|e| e.to_string())?;
    fs::write(index_file, content).map_err(|e| format!("Failed writing index.json: {}", e))
}

#[tauri::command(async)]
pub fn install_pack_from_file(app: tauri::AppHandle, archive_path: String) -> Result<String, String> {
    let app_dir = app.path().app_data_dir().map_err(|e| format!("Failed resolving app data directory: {}", e))?;
    let path = PathBuf::from(&archive_path);
    let trust = get_pack_trust()?;
    let app_version = app.package_info().version.to_string();
    verify_and_extract_pack_for_app(&path, &app_dir, &trust, None, Some(&app_version))
}

/// The pack an archive holds, from its signed manifest: id, version and the app it requires. Reads the archive's
/// first entries when the manifest carries `pack`; an older archive is read to its `manifest.json`, whose bytes are
/// checked against the signed digest before they are trusted.
pub fn read_archive_pack_info(archive_path: &Path, trust: &PackTrust) -> Result<ArchivePackInfo, String> {
    let manifest = read_and_verify_manifest(archive_path, trust)?.manifest;
    if let Some(info) = manifest.pack.clone() {
        return Ok(info);
    }
    let expected = manifest.files.get("manifest.json").ok_or("Signed manifest lists no manifest.json")?;
    let file = File::open(archive_path).map_err(|e| format!("Failed to open archive: {}", e))?;
    let mut archive = Archive::new(GzDecoder::new(file));
    for entry_res in archive.entries().map_err(|e| format!("Failed to read archive entries: {}", e))? {
        let mut entry = entry_res.map_err(|e| format!("Invalid archive entry: {}", e))?;
        if validate_archive_entry(&entry)? != "manifest.json" {
            continue;
        }
        let mut data = Vec::new();
        entry.read_to_end(&mut data).map_err(|e| format!("Failed reading manifest.json: {}", e))?;
        if crate::encoding::sha256_hex_of_bytes(&data) != expected.to_lowercase() {
            return Err("manifest.json does not match its signed digest".into());
        }
        let m: PackManifest = serde_json::from_slice(&data).map_err(|e| format!("Invalid manifest.json: {}", e))?;
        return Ok(ArchivePackInfo { id: m.id, version: m.version, requires_app: m.requires_app });
    }
    Err("Pack archive holds no manifest.json".into())
}

/// The installed version of a pack, from its manifest; `None` when it is not installed or names no version.
pub fn installed_pack_version(app_data_dir: &Path, pack_id: &str) -> Option<String> {
    if !crate::workspace::valid_pack_id(pack_id) {
        return None;
    }
    let m = read_pack_manifest_value(&app_data_dir.join("packs").join(pack_id))?;
    m.get("version").and_then(|v| v.as_str()).map(str::to_string)
}

/// Put right what an install, rollback or download cut short (a crash, a power loss) left behind, under the install
/// lock, before anything is installed this run. A pack missing from `packs/` is restored from where the interrupted
/// step held it (a rollback's swap, or the kept previous version); the rest (half-extracted staging, partial
/// downloads, vendor swaps) is removed. Names carrying this process's id are in use and left alone. Returns what it
/// did, for the log.
pub fn recover_interrupted(app_data_dir: &Path) -> Vec<String> {
    let _lock = INSTALL_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut done = Vec::new();
    let packs = app_data_dir.join("packs");
    let ours = format!("_{}_", std::process::id());
    let leftovers = |dir: &Path, prefixes: &[&str]| -> Vec<PathBuf> {
        fs::read_dir(dir)
            .map(|rd| {
                rd.flatten()
                    .map(|e| e.path())
                    .filter(|p| {
                        let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
                        prefixes.iter().any(|pre| name.starts_with(pre)) && !name.contains(&ours)
                    })
                    .collect()
            })
            .unwrap_or_default()
    };
    // A rollback cut between its two renames holds the current version in its swap folder.
    for swap in leftovers(&packs, &[".rollback_"]) {
        let id = read_pack_manifest_value(&swap).and_then(|m| m.get("id").and_then(|v| v.as_str()).map(str::to_string));
        match id {
            Some(id) if crate::workspace::valid_pack_id(&id) && !packs.join(&id).exists() => {
                if fs::rename(&swap, packs.join(&id)).is_ok() {
                    done.push(format!("restored {id} from an interrupted rollback"));
                }
            }
            _ => {
                let _ = fs::remove_dir_all(&swap);
                done.push(format!("removed {}", swap.display()));
            }
        }
    }
    // An install cut after keeping the previous version and before placing the new one leaves the pack missing.
    if let Ok(rd) = fs::read_dir(packs.join(".previous")) {
        for kept in rd.flatten().map(|e| e.path()) {
            let Some(id) = kept.file_name().map(|n| n.to_string_lossy().to_string()) else { continue };
            if crate::workspace::valid_pack_id(&id) && !packs.join(&id).exists() && fs::rename(&kept, packs.join(&id)).is_ok() {
                done.push(format!("restored {id} from its kept version after an interrupted install"));
            }
        }
    }
    // A removal cut short leaves the pack's folder set aside under `.removing_` (`remove.rs`), already out of the index.
    for leftover in leftovers(&packs, &[".staging_extract_", ".download-", ".removing_"]) {
        let _ = if leftover.is_dir() { fs::remove_dir_all(&leftover) } else { fs::remove_file(&leftover) };
        done.push(format!("removed {}", leftover.display()));
    }
    if let Ok(rd) = fs::read_dir(app_data_dir.join("toolchains")) {
        for pack_tc in rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()) {
            for swap in leftovers(&pack_tc, &[".vendor_swap_"]) {
                if !pack_tc.join("vendor").exists() && fs::rename(&swap, pack_tc.join("vendor")).is_ok() {
                    done.push(format!("restored the vendored sources in {}", pack_tc.display()));
                } else {
                    let _ = fs::remove_dir_all(&swap);
                    done.push(format!("removed {}", swap.display()));
                }
            }
        }
    }
    if !done.is_empty() && packs.is_dir() {
        let _ = update_pack_index(&packs);
    }
    done
}

/// The version kept before a pack's last install (what [`rollback_pack_in`] would restore), if one is kept.
pub fn previous_pack_version_in(app_data_dir: &Path, pack_id: &str) -> Option<String> {
    if !crate::workspace::valid_pack_id(pack_id) {
        return None;
    }
    let m = read_pack_manifest_value(&app_data_dir.join("packs").join(".previous").join(pack_id))?;
    m.get("version").and_then(|v| v.as_str()).map(str::to_string)
}

/// Swap a pack with the version kept before its last install, both ways: rolling back twice restores the newer one.
/// The kept version is checked as an install would check it first ([`rollback_refusal`]): a version signed with a
/// revoked key, withdrawn by digest, or below a minimum version is refused and the installed one stays.
pub fn rollback_pack_in(app_data_dir: &Path, pack_id: &str, trust: &PackTrust, app_version: Option<&str>) -> Result<String, String> {
    if !crate::workspace::valid_pack_id(pack_id) {
        return Err(format!("Invalid pack ID: {pack_id:?}"));
    }
    let _lock = INSTALL_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let packs = app_data_dir.join("packs");
    let current = packs.join(pack_id);
    let previous = packs.join(".previous").join(pack_id);
    if !previous.is_dir() {
        return Err("There is no earlier version of this pack to go back to.".into());
    }
    if let Some(why) = rollback_refusal(app_data_dir, pack_id, trust, app_version) {
        return Err(why); // The Library prefixes "Could not go back."
    }
    let swap = packs.join(format!(".{}", staging_name("rollback")));
    if current.exists() {
        fs::rename(&current, &swap).map_err(|e| format!("Failed setting the current version aside: {e}"))?;
    }
    if let Err(e) = fs::rename(&previous, &current) {
        if swap.exists() {
            let _ = fs::rename(&swap, &current);
        }
        return Err(format!("Failed restoring the earlier version: {e}"));
    }
    if swap.exists() {
        fs::rename(&swap, &previous).map_err(|e| format!("Failed keeping the newer version: {e}"))?;
    }
    let vendor = app_data_dir.join("toolchains").join(pack_id);
    let (v_now, v_kept) = (vendor.join("vendor"), vendor.join(".previous-vendor"));
    if v_kept.is_dir() {
        let v_swap = vendor.join(format!(".{}", staging_name("vendor_swap")));
        if v_now.exists() {
            let _ = fs::rename(&v_now, &v_swap);
        }
        let _ = fs::rename(&v_kept, &v_now);
        if v_swap.exists() {
            let _ = fs::rename(&v_swap, &v_kept);
        }
    }
    update_pack_index(&packs)?;
    installed_pack_version(app_data_dir, pack_id).ok_or_else(|| "The restored version names no version".into())
}

/// The kept version the Library offers to go back to: `None` when none is kept, or when going back to it would be
/// refused ([`rollback_refusal`]), so the Library never offers a version it cannot restore.
#[tauri::command]
pub fn previous_pack_version(app: tauri::AppHandle, pack_id: String) -> Result<Option<String>, String> {
    let app_dir = app.path().app_data_dir().map_err(|e| format!("Failed resolving app data directory: {}", e))?;
    let Some(version) = previous_pack_version_in(&app_dir, &pack_id) else { return Ok(None) };
    let trust = get_pack_trust()?;
    let app_version = app.package_info().version.to_string();
    if let Some(why) = rollback_refusal(&app_dir, &pack_id, &trust, Some(&app_version)) {
        log::warn!("packs: the kept {pack_id} {version} is not offered: {why}");
        return Ok(None);
    }
    Ok(Some(version))
}

#[tauri::command(async)]
pub fn rollback_pack(app: tauri::AppHandle, pack_id: String) -> Result<String, String> {
    let app_dir = app.path().app_data_dir().map_err(|e| format!("Failed resolving app data directory: {}", e))?;
    let trust = get_pack_trust()?;
    let app_version = app.package_info().version.to_string();
    rollback_pack_in(&app_dir, &pack_id, &trust, Some(&app_version))
}
