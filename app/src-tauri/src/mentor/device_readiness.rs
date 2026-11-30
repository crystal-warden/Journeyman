//! Probes device capabilities and manages resource snapshots for tiering.

use super::*;
use crate::ReadinessSnapshot;
use tauri::Manager;

/// Probe this device and resolve which capabilities it unlocks.
///
/// Replaces the frontend's HTTP fetch to a Python server that is never shipped or started. Resolving
/// in the backend means the device is actually probed in a packaged build — previously every machine
/// fell through to a hardcoded floor-tier list.
#[tauri::command]
pub fn resolve_capabilities(
    mode: Option<String>,
    context: Option<String>,
) -> Result<capabilities::Resolution, String> {
    capabilities::resolve(
        mode.as_deref().unwrap_or("adult"),
        context.as_deref().unwrap_or("individual"),
    )
}

/// Resident set size (MB) for a pid via `ps` — cross-platform (macOS + Linux), no new crate. `ps`
/// reports RSS in KB. None if the process is gone or `ps` is unavailable.
pub(crate) fn process_rss_mb(pid: u32) -> Option<f64> {
  let out = std::process::Command::new("ps")
    .args(["-o", "rss=", "-p", &pid.to_string()])
    .output()
    .ok()?;
  String::from_utf8_lossy(&out.stdout)
    .trim()
    .parse::<f64>()
    .ok()
    .map(|kb| kb / 1024.0)
}

pub(crate) fn dir_size_bytes(path: &std::path::Path) -> u64 {
  let mut acc = 0u64;
  if let Ok(entries) = std::fs::read_dir(path) {
    for e in entries.flatten() {
      match e.metadata() {
        Ok(md) if md.is_dir() => acc += dir_size_bytes(&e.path()),
        Ok(md) => acc += md.len(),
        Err(_) => {}
      }
    }
  }
  acc
}

/// A point-in-time resource snapshot: the app process's resident memory, the sidecar's (when a
/// model is serving), and the total app-data footprint (the storage-growth signal — the 46 GB WAL is
/// why this exists). Called before and after an acceptance run and during generation.
#[tauri::command]
pub fn readiness_snapshot(app: tauri::AppHandle) -> ReadinessSnapshot {
  let app_rss = process_rss_mb(std::process::id()).unwrap_or(0.0);
  let sidecar_pid = sidecar_pidfile(&app)
    .and_then(|pf| std::fs::read_to_string(pf).ok())
    .and_then(|s| s.trim().parse::<u32>().ok());
  let sidecar_rss = sidecar_pid.and_then(process_rss_mb);
  let app_data_mb = app
    .path()
    .app_data_dir()
    .ok()
    .map(|d| dir_size_bytes(d.as_path()) as f64 / 1_048_576.0)
    .unwrap_or(0.0);
  let r1 = |v: f64| (v * 10.0).round() / 10.0;
  ReadinessSnapshot {
    app_rss_mb: r1(app_rss),
    sidecar_rss_mb: sidecar_rss.map(r1),
    app_data_mb: r1(app_data_mb),
    sidecar_running: sidecar_rss.is_some(),
  }
}

/// The folder the readiness profiles are written in, under the app data folder.
pub const DIR: &str = "readiness";

/// Delete My Data: remove every readiness profile (`profile-*.json`) under `base`, and the folder when that leaves it
/// empty.
pub fn remove_profiles(base: &std::path::Path) -> Result<(), String> {
  let dir = base.join(DIR);
  for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
    let name = entry.file_name();
    let name = name.to_string_lossy();
    if name.starts_with("profile-") && name.ends_with(".json") {
      std::fs::remove_file(entry.path()).map_err(|e| e.to_string())?;
    }
  }
  if std::fs::read_dir(&dir).map(|mut d| d.next().is_none()).unwrap_or(false) {
    let _ = std::fs::remove_dir(&dir);
  }
  Ok(())
}

/// Write a filled readiness profile to `app_data/readiness/profile-<ts>.json` — the learner-
/// machine profile as a real, inspectable file, not a console dump. Returns the path written.
#[tauri::command]
pub fn write_readiness_profile(app: tauri::AppHandle, json: String) -> Result<String, String> {
  let dir = app
    .path()
    .app_data_dir()
    .map_err(|e| e.to_string())?
    .join(DIR);
  std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  let ts = std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_secs())
    .unwrap_or(0);
  let path = dir.join(format!("profile-{ts}.json"));
  std::fs::write(&path, json).map_err(|e| e.to_string())?;
  Ok(path.to_string_lossy().into_owned())
}
