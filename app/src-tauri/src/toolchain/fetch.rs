//! Official Rust toolchain fetcher and host toolchain validator.
//!
//! A pack's manifest declares toolchain requirements. When install-time choice is "Download official
//! Rust toolchain", `download_and_extract_toolchain` fetches the archive from static.rust-lang.org,
//! verifies its SHA-256 checksum, and places cargo/rustc/rust-std/rustfmt/clippy in `toolchains/<pack>/<triple>/sysroot/`.
//! When choice is "Use my own Rust", `check_host_toolchain` locates cargo/rustc on PATH or user directory,
//! verifies component availability and version requirements, and records the choice.

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::Manager;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PackToolchainConfig {
    pub fulfillment: String, // "bundled" | "host"
    pub custom_host_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostToolchainCheck {
    pub valid: bool,
    pub cargo_path: Option<String>,
    pub rustc_path: Option<String>,
    pub version: Option<String>,
    pub version_ok: bool,
    pub fmt_ok: bool,
    pub clippy_ok: bool,
    pub missing: Vec<String>,
    pub fix_commands: Vec<String>,
    pub warnings: Vec<String>,
}

/// Retrieve host triple for official toolchain download URL.
pub fn get_host_triple() -> Result<&'static str, String> {
    let arch = std::env::consts::ARCH;
    let os = std::env::consts::OS;
    match (os, arch) {
        ("linux", "x86_64") => Ok("x86_64-unknown-linux-gnu"),
        ("linux", "aarch64") => Ok("aarch64-unknown-linux-gnu"),
        ("macos", "x86_64") => Ok("x86_64-apple-darwin"),
        ("macos", "aarch64") => Ok("aarch64-apple-darwin"),
        ("windows", "x86_64") => Ok("x86_64-pc-windows-msvc"),
        ("windows", "aarch64") => Ok("aarch64-pc-windows-msvc"),
        _ => Err(format!("Unsupported target platform {} {}", os, arch)),
    }
}

fn fetch_toolchain_checksum(
    client: &reqwest::blocking::Client,
    checksum_url: &str,
) -> Result<String, String> {
    let checksum_resp = client
        .get(checksum_url)
        .send()
        .map_err(|e| format!("Failed requesting checksum: {}", e))?;
    if !checksum_resp.status().is_success() {
        return Err(format!("Checksum URL returned HTTP status {}", checksum_resp.status()));
    }
    let checksum_text = checksum_resp
        .text()
        .map_err(|e| format!("Failed reading checksum response: {}", e))?;
    let expected = checksum_text
        .split_whitespace()
        .next()
        .ok_or("Invalid checksum format in server response")?
        .trim()
        .to_lowercase();
    Ok(expected)
}

fn download_toolchain_archive_file(
    client: &reqwest::blocking::Client,
    archive_url: &str,
    temp_archive_path: &Path,
) -> Result<(), String> {
    let mut downloaded_bytes: u64 = 0;
    if temp_archive_path.exists() {
        if let Ok(meta) = fs::metadata(temp_archive_path) {
            downloaded_bytes = meta.len();
        }
    }

    let mut req = client.get(archive_url);
    if downloaded_bytes > 0 {
        req = req.header("Range", format!("bytes={}-", downloaded_bytes));
    }

    let mut resp = req.send().map_err(|e| format!("Download request failed: {}", e))?;
    if resp.status().as_u16() == 416 {
        downloaded_bytes = 0;
        let _ = fs::remove_file(temp_archive_path);
        resp = client
            .get(archive_url)
            .send()
            .map_err(|e| format!("Re-download request failed: {}", e))?;
    }

    if !resp.status().is_success() && resp.status().as_u16() != 206 {
        return Err(format!("Download failed with HTTP status {}", resp.status()));
    }

    let mut file = if downloaded_bytes > 0 && resp.status().as_u16() == 206 {
        fs::OpenOptions::new()
            .append(true)
            .open(temp_archive_path)
            .map_err(|e| format!("Failed to open temp file for append: {}", e))?
    } else {
        File::create(temp_archive_path)
            .map_err(|e| format!("Failed to create temp download file: {}", e))?
    };

    let mut buffer = [0u8; 64 * 1024];
    loop {
        let bytes_read = resp
            .read(&mut buffer)
            .map_err(|e| format!("Error during download read: {}", e))?;
        if bytes_read == 0 {
            break;
        }
        file.write_all(&buffer[..bytes_read])
            .map_err(|e| format!("Error writing download chunk: {}", e))?;
    }
    Ok(())
}

fn verify_toolchain_archive_sha256(
    temp_archive_path: &Path,
    expected_sha256: &str,
) -> Result<(), String> {
    let mut downloaded_file = File::open(temp_archive_path)
        .map_err(|e| format!("Failed opening downloaded archive for verification: {}", e))?;
    let mut hasher = Sha256::new();
    let mut verify_buf = [0u8; 1024 * 1024];
    loop {
        let n = downloaded_file
            .read(&mut verify_buf)
            .map_err(|e| format!("Failed reading file for checksum: {}", e))?;
        if n == 0 {
            break;
        }
        hasher.update(&verify_buf[..n]);
    }
    let actual_sha256 = crate::encoding::hex(&hasher.finalize());
    if actual_sha256.to_lowercase() != expected_sha256 {
        let _ = fs::remove_file(temp_archive_path);
        return Err(format!(
            "Toolchain download checksum mismatch: expected {}, got {}",
            expected_sha256, actual_sha256
        ));
    }
    Ok(())
}

fn extract_archive_entry_file(
    entry: &mut tar::Entry<'_, impl Read>,
    dest_path: &Path,
    rel_path: &str,
) -> Result<(), String> {
    if entry.header().entry_type().is_dir() {
        fs::create_dir_all(dest_path)
            .map_err(|e| format!("Failed creating dir {}: {}", dest_path.display(), e))?;
        return Ok(());
    }
    if let Some(parent) = dest_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating parent dir: {}", e))?;
    }
    let mut out = File::create(dest_path)
        .map_err(|e| format!("Failed creating file {}: {}", dest_path.display(), e))?;
    std::io::copy(entry, &mut out).map_err(|e| format!("Failed extracting file: {}", e))?;

    #[cfg(unix)]
    if rel_path.starts_with("bin/") {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(dest_path, fs::Permissions::from_mode(0o755));
    }
    Ok(())
}

fn extract_toolchain_tar_gz(
    temp_archive_path: &Path,
    target_triple: &str,
    staging_sysroot: &Path,
) -> Result<(), String> {
    let archive_file = File::open(temp_archive_path)
        .map_err(|e| format!("Failed opening archive for extraction: {}", e))?;
    let gz = flate2::read::GzDecoder::new(archive_file);
    let mut archive = tar::Archive::new(gz);

    let std_component = format!("rust-std-{}", target_triple);
    let valid_components = [
        "cargo",
        "rustc",
        "rustfmt-preview",
        "clippy-preview",
        std_component.as_str(),
    ];

    for entry_res in archive.entries().map_err(|e| format!("Failed reading entries: {}", e))? {
        let mut entry = entry_res.map_err(|e| format!("Invalid tar entry: {}", e))?;
        let path = entry
            .path()
            .map_err(|e| format!("Invalid entry path: {}", e))?
            .to_string_lossy()
            .replace('\\', "/");

        let parts: Vec<&str> = path.split('/').collect();
        if parts.len() >= 3 && valid_components.contains(&parts[1]) {
            let rel_path = parts[2..].join("/");
            // The archive's own checksum comes from the same place as the archive, so it proves nothing about intent:
            // a path that climbs out (`..`) or is absolute is refused rather than written outside the staging folder.
            if parts[2..].iter().any(|p| *p == ".." || p.contains(':')) || rel_path.starts_with('/') {
                return Err(format!("Toolchain archive entry escapes its folder: {path}"));
            }
            if !rel_path.is_empty() {
                let dest_path = staging_sysroot.join(&rel_path);
                extract_archive_entry_file(&mut entry, &dest_path, &rel_path)?;
            }
        }
    }
    Ok(())
}

fn promote_staging_sysroot(
    toolchains_dir: &Path,
    target_triple: &str,
    staging_sysroot: &Path,
) -> Result<PathBuf, String> {
    let target_dir = toolchains_dir.join(target_triple);
    let final_sysroot = target_dir.join("sysroot");

    if target_dir.exists() {
        let _ = fs::remove_dir_all(&target_dir);
    }
    fs::create_dir_all(&target_dir)
        .map_err(|e| format!("Failed creating target triple dir: {}", e))?;

    let staging_parent = toolchains_dir.join(format!(".staging_{}", target_triple));
    fs::rename(staging_sysroot, &final_sysroot)
        .map_err(|e| format!("Failed placing extracted sysroot into final position: {}", e))?;
    let _ = fs::remove_dir_all(&staging_parent);

    let cargo_bin = final_sysroot.join("bin").join(format!("cargo{}", std::env::consts::EXE_SUFFIX));
    let rustc_bin = final_sysroot.join("bin").join(format!("rustc{}", std::env::consts::EXE_SUFFIX));

    if !cargo_bin.exists() || !rustc_bin.exists() {
        return Err(format!(
            "Toolchain extraction incomplete: cargo/rustc binaries missing in {}",
            final_sysroot.display()
        ));
    }

    Ok(final_sysroot)
}

/// Download official Rust toolchain archive and verify checksum.
pub fn download_and_extract_toolchain(
    pack_id: &str,
    version: &str,
    target_triple: &str,
    app_data_dir: &Path,
) -> Result<PathBuf, String> {
    // Both come from the webview and name a folder and a file: plain names only, checked before anything else.
    if !crate::workspace::valid_pack_id(pack_id) {
        return Err(format!("{pack_id:?} is not a pack id"));
    }
    if !valid_toolchain_version(version) {
        return Err(format!("{version:?} is not a toolchain version"));
    }
    crate::offline::refuse_if_offline(crate::offline::Purpose::Download)?;
    let toolchains_dir = app_data_dir.join("toolchains").join(pack_id);
    fs::create_dir_all(&toolchains_dir)
        .map_err(|e| format!("Failed to create toolchains directory: {}", e))?;

    if let Ok(avail) = crate::platform::get_available_disk_space(&toolchains_dir) {
        if avail < 500 * 1024 * 1024 {
            return Err(format!(
                "Insufficient free space for toolchain (available {} MB, required 500 MB)",
                avail / (1024 * 1024)
            ));
        }
    }

    let archive_name = format!("rust-{}-{}.tar.gz", version, target_triple);
    let archive_url = format!("https://static.rust-lang.org/dist/{}", archive_name);
    let checksum_url = format!("{}.sha256", archive_url);

    let client = reqwest::blocking::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("Failed creating HTTP client: {}", e))?;

    let expected_sha256 = fetch_toolchain_checksum(&client, &checksum_url)?;
    let temp_archive_path = toolchains_dir.join(format!(".download_{}", archive_name));
    download_toolchain_archive_file(&client, &archive_url, &temp_archive_path)?;
    verify_toolchain_archive_sha256(&temp_archive_path, &expected_sha256)?;

    let staging_sysroot = toolchains_dir.join(format!(".staging_{}", target_triple)).join("sysroot");
    if staging_sysroot.exists() {
        let _ = fs::remove_dir_all(&staging_sysroot);
    }
    fs::create_dir_all(&staging_sysroot)
        .map_err(|e| format!("Failed creating staging sysroot dir: {}", e))?;

    extract_toolchain_tar_gz(&temp_archive_path, target_triple, &staging_sysroot)?;
    let _ = fs::remove_file(&temp_archive_path);

    promote_staging_sysroot(&toolchains_dir, target_triple, &staging_sysroot)
}

/// A Rust release name as static.rust-lang.org spells it (`1.85.0`, `beta`, `nightly-2026-01-01`): letters, digits,
/// dots and hyphens, so it can never add a folder to the archive's file name or a path to its address.
fn valid_toolchain_version(version: &str) -> bool {
    !version.is_empty()
        && version.len() <= 64
        && !version.starts_with('.')
        && version.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
}

fn build_search_paths(custom_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut search_paths = Vec::new();
    if let Some(dir) = custom_dir {
        search_paths.push(dir.to_path_buf());
        search_paths.push(dir.join("bin"));
    }
    if let Ok(home) = std::env::var("HOME") {
        search_paths.push(PathBuf::from(home).join(".cargo").join("bin"));
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for p in std::env::split_paths(&path_var) {
            search_paths.push(p);
        }
    }
    search_paths
}

fn find_host_binary(name: &str, search_paths: &[PathBuf]) -> Option<PathBuf> {
    let fname = format!("{}{}", name, std::env::consts::EXE_SUFFIX);
    search_paths
        .iter()
        .map(|p| p.join(&fname))
        .find(|candidate| candidate.is_file())
}

fn inspect_rustc(
    rustc_path: Option<&PathBuf>,
    min_version: Option<&str>,
    warnings: &mut Vec<String>,
    missing: &mut Vec<String>,
    fix_commands: &mut Vec<String>,
) -> (Option<String>, bool) {
    let Some(r_path) = rustc_path else {
        missing.push("rustc".to_string());
        fix_commands.push("curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh".to_string());
        return (None, true);
    };

    let Ok(out) = Command::new(r_path).arg("--version").output() else {
        return (None, true);
    };

    if !out.status.success() {
        return (None, true);
    }

    let ver_str = String::from_utf8_lossy(&out.stdout);
    let ver = ver_str.split_whitespace().nth(1).map(String::from);
    let mut version_ok = true;

    if let (Some(v), Some(min_v)) = (ver.as_deref(), min_version) {
        if compare_versions(v, min_v) == std::cmp::Ordering::Less {
            version_ok = false;
            warnings.push(format!(
                "Host Rust version {} is below pack requirement {}; some features may fail to compile",
                v, min_v
            ));
        }
    }

    (ver, version_ok)
}

fn inspect_cargo_components(
    cargo_path: Option<&PathBuf>,
    missing: &mut Vec<String>,
    fix_commands: &mut Vec<String>,
) -> (bool, bool) {
    let Some(c_path) = cargo_path else {
        missing.push("cargo".to_string());
        return (false, false);
    };

    let fmt_ok = Command::new(c_path)
        .args(["fmt", "--version"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !fmt_ok {
        missing.push("rustfmt".to_string());
    }

    let clippy_ok = Command::new(c_path)
        .args(["clippy", "--version"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if !clippy_ok {
        missing.push("clippy".to_string());
    }

    if !fmt_ok || !clippy_ok {
        let mut comps = Vec::new();
        if !fmt_ok {
            comps.push("rustfmt");
        }
        if !clippy_ok {
            comps.push("clippy");
        }
        fix_commands.push(format!("rustup component add {}", comps.join(" ")));
    }

    (fmt_ok, clippy_ok)
}

/// Check available host Rust installation against manifest requirements.
/// [`check_host_toolchain`], refusing a `custom_dir` inside any of `refused_roots` (app data and the workspaces). The
/// check runs the folder's `rustc` and `cargo` outside the sandbox, and the learner's sandboxed programs can write the
/// workspaces, so a program could leave a `rustc` there for the app to run unconfined. Nothing in the folder is run
/// when it is refused.
pub fn check_host_toolchain_outside(
    custom_dir: Option<&Path>,
    min_version: Option<&str>,
    refused_roots: &[PathBuf],
) -> HostToolchainCheck {
    if let Some(dir) = custom_dir {
        let real = |p: &Path| p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
        let dir = real(dir);
        if refused_roots.iter().any(|root| dir.starts_with(real(root))) {
            return HostToolchainCheck {
                valid: false,
                cargo_path: None,
                rustc_path: None,
                version: None,
                version_ok: false,
                fmt_ok: false,
                clippy_ok: false,
                missing: vec!["rustc".into(), "cargo".into()],
                fix_commands: Vec::new(),
                warnings: vec![format!(
                    "{} is inside the app's own folder, where your programs can write; choose the folder of a Rust you installed yourself.",
                    dir.display()
                )],
            };
        }
    }
    check_host_toolchain(custom_dir, min_version)
}

pub fn check_host_toolchain(
    custom_dir: Option<&Path>,
    min_version: Option<&str>,
) -> HostToolchainCheck {
    let search_paths = build_search_paths(custom_dir);
    let rustc_path = find_host_binary("rustc", &search_paths);
    let cargo_path = find_host_binary("cargo", &search_paths);

    let mut missing = Vec::new();
    let mut fix_commands = Vec::new();
    let mut warnings = Vec::new();

    let (version, version_ok) = inspect_rustc(
        rustc_path.as_ref(),
        min_version,
        &mut warnings,
        &mut missing,
        &mut fix_commands,
    );

    let (fmt_ok, clippy_ok) = inspect_cargo_components(
        cargo_path.as_ref(),
        &mut missing,
        &mut fix_commands,
    );

    let valid = rustc_path.is_some() && cargo_path.is_some() && fmt_ok && clippy_ok;

    HostToolchainCheck {
        valid,
        cargo_path: cargo_path.map(|p| p.to_string_lossy().to_string()),
        rustc_path: rustc_path.map(|p| p.to_string_lossy().to_string()),
        version,
        version_ok,
        fmt_ok,
        clippy_ok,
        missing,
        fix_commands,
        warnings,
    }
}

/// Simple semver version comparison helper.
fn compare_versions(v1: &str, v2: &str) -> std::cmp::Ordering {
    let parse_nums = |s: &str| -> Vec<u64> {
        s.split('.')
            .map(|p| p.split('-').next().unwrap_or("0").parse().unwrap_or(0))
            .collect()
    };
    let n1 = parse_nums(v1);
    let n2 = parse_nums(v2);
    n1.cmp(&n2)
}

pub fn save_pack_toolchain_config(
    app_data_dir: &Path,
    pack_id: &str,
    config: &PackToolchainConfig,
) -> Result<(), String> {
    // The id comes from the webview and names a folder under `packs/`.
    if !crate::workspace::valid_pack_id(pack_id) {
        return Err(format!("{pack_id:?} is not a pack id"));
    }
    let pack_dir = app_data_dir.join("packs").join(pack_id);
    fs::create_dir_all(&pack_dir).map_err(|e| e.to_string())?;
    let file_path = pack_dir.join("toolchain_choice.json");
    let content = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    fs::write(file_path, content).map_err(|e| e.to_string())
}

pub fn load_pack_toolchain_config(app_data_dir: &Path, pack_id: &str) -> PackToolchainConfig {
    if !crate::workspace::valid_pack_id(pack_id) {
        return PackToolchainConfig { fulfillment: "bundled".to_string(), custom_host_path: None };
    }
    let file_path = app_data_dir
        .join("packs")
        .join(pack_id)
        .join("toolchain_choice.json");
    if let Ok(data) = fs::read_to_string(&file_path) {
        if let Ok(cfg) = serde_json::from_str(&data) {
            return cfg;
        }
    }
    PackToolchainConfig {
        fulfillment: "bundled".to_string(),
        custom_host_path: None,
    }
}

#[tauri::command(async)]
pub fn fetch_pack_toolchain(
    app: tauri::AppHandle,
    pack_id: String,
    version: String,
) -> Result<String, String> {
    let app_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed resolving app data dir: {}", e))?;
    let triple = get_host_triple()?;
    let sysroot = download_and_extract_toolchain(&pack_id, &version, triple, &app_dir)?;
    Ok(sysroot.to_string_lossy().to_string())
}

#[tauri::command(async)]
pub fn validate_host_rust(
    app: tauri::AppHandle,
    custom_path: Option<String>,
    min_version: Option<String>,
) -> HostToolchainCheck {
    let path = custom_path.map(PathBuf::from);
    let mut refused = vec![crate::workspace::app_data_base(&app)];
    refused.extend(crate::workspace::root::workspaces_root(&app).ok());
    check_host_toolchain_outside(path.as_deref(), min_version.as_deref(), &refused)
}

#[tauri::command]
pub fn set_toolchain_preference(
    app: tauri::AppHandle,
    pack_id: String,
    fulfillment: String,
    custom_path: Option<String>,
) -> Result<(), String> {
    let app_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed resolving app data dir: {}", e))?;
    let cfg = PackToolchainConfig {
        fulfillment,
        custom_host_path: custom_path,
    };
    save_pack_toolchain_config(&app_dir, &pack_id, &cfg)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn test_host_toolchain_check() {
        let res = check_host_toolchain(None, Some("1.70.0"));
        assert!(res.cargo_path.is_some());
        assert!(res.rustc_path.is_some());
        assert!(res.version_ok);
    }

    #[test]
    fn test_version_comparison() {
        assert_eq!(compare_versions("1.97.0", "1.85.0"), std::cmp::Ordering::Greater);
        assert_eq!(compare_versions("1.84.0", "1.85.0"), std::cmp::Ordering::Less);
        assert_eq!(compare_versions("1.85.0", "1.85.0"), std::cmp::Ordering::Equal);
    }

    #[test]
    fn test_save_and_load_config() {
        let temp = TempDir::new().unwrap();
        let cfg = PackToolchainConfig {
            fulfillment: "host".to_string(),
            custom_host_path: Some("/usr/bin".to_string()),
        };
        save_pack_toolchain_config(temp.path(), "rust-book", &cfg).unwrap();
        let loaded = load_pack_toolchain_config(temp.path(), "rust-book");
        assert_eq!(loaded, cfg);
    }

    #[test]
    #[ignore]
    fn test_real_fetch_pack_toolchain_mac() {
        let temp = TempDir::new().unwrap();
        let triple = get_host_triple().unwrap();
        let sysroot = download_and_extract_toolchain("rust-book", "1.97.0", triple, temp.path()).unwrap();
        println!("SYSROOT: {}", sysroot.display());
        let bin_dir = sysroot.join("bin");
        println!("LS SYSROOT/BIN:");
        if let Ok(entries) = std::fs::read_dir(&bin_dir) {
            let mut names: Vec<String> = entries.flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
            names.sort();
            for name in names {
                println!("  {}", name);
            }
        }
        assert!(bin_dir.join("rustfmt").exists() || bin_dir.join("rustfmt.exe").exists());
        assert!(bin_dir.join("cargo-clippy").exists() || bin_dir.join("cargo-clippy.exe").exists());
    }
}
