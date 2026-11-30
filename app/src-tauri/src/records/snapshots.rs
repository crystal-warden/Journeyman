//! Workspace snapshots, one content-addressed file each: `records/snapshots/<manifest hash>.json`.
//!
//! A "Commit to Record" names its files by a manifest hash in the ledger (ledger/snapshot.ts); this is
//! where the bytes live. They were one growing document, so every commit rewrote every earlier one and
//! the document would eventually pass the size bound; now each commit is written once and never
//! rewritten. The backend recomputes the manifest hash before storing, so a file's name is always the
//! hash of what it holds: the webview cannot store bytes under another commit's name.

use serde::{Deserialize, Serialize};
use crate::encoding::sha256_hex;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The largest snapshot kept: the files of one commit, as text. A workspace past this is refused with
/// a message the commit bar shows, instead of filling the disk.
pub const MAX_SNAPSHOT_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Snapshot {
  /// Relative path to file content, exactly as committed.
  pub files: BTreeMap<String, String>,
  /// ms since epoch, when the snapshot was stored.
  pub t: f64,
}

pub fn snapshots_dir(records: &Path) -> PathBuf {
  records.join("snapshots")
}

/// ledger/snapshot.ts `manifestHash`: sha256 over the JSON of the path-sorted `[path, sha256(content)]`
/// pairs. A `BTreeMap` iterates in path order, and serde_json writes the pairs as JSON.stringify does.
pub fn manifest_hash(files: &BTreeMap<String, String>) -> String {
  let pairs: Vec<[String; 2]> = files.iter().map(|(p, c)| [p.clone(), sha256_hex(c)]).collect();
  sha256_hex(&serde_json::to_string(&pairs).expect("strings serialize"))
}

fn valid_hash(hash: &str) -> bool {
  hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// Store a snapshot under its manifest hash. Idempotent: a hash already stored is not rewritten.
pub fn put_at(records: &Path, hash: &str, files: BTreeMap<String, String>, t: f64) -> Result<(), String> {
  if !valid_hash(hash) {
    return Err("a snapshot is named by a 64-character manifest hash".into());
  }
  let size: usize = files.iter().map(|(p, c)| p.len() + c.len()).sum();
  if size > MAX_SNAPSHOT_BYTES {
    return Err(format!(
      "this commit's files come to {:.1} MB; a snapshot keeps at most {} MB",
      size as f64 / 1_048_576.0,
      MAX_SNAPSHOT_BYTES / 1_048_576
    ));
  }
  if manifest_hash(&files) != hash {
    return Err("the snapshot's files do not match its manifest hash".into());
  }
  let dir = snapshots_dir(records);
  let path = dir.join(format!("{hash}.json"));
  if path.exists() {
    return Ok(());
  }
  std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
  let text = serde_json::to_string(&Snapshot { files, t }).map_err(|e| e.to_string())?;
  crate::platform::atomic_file::write_atomic(&path, text.as_bytes()).map_err(|e| e.to_string())
}

/// The snapshot stored under `hash`, or `None`.
pub fn get_at(records: &Path, hash: &str) -> Result<Option<Snapshot>, String> {
  if !valid_hash(hash) {
    return Ok(None);
  }
  match std::fs::read_to_string(snapshots_dir(records).join(format!("{hash}.json"))) {
    Ok(text) => serde_json::from_str(&text).map(Some).map_err(|e| e.to_string()),
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
    Err(e) => Err(e.to_string()),
  }
}

/// Remove every snapshot ("Delete My Data" removes the whole records folder, this with it).
pub fn clear_at(records: &Path) -> Result<(), String> {
  crate::fsutil::remove_dir_all_if_present(&snapshots_dir(records))
}

fn records_of(app: &tauri::AppHandle) -> PathBuf {
  super::store::records_dir(&crate::workspace::app_data_base(app))
}

#[tauri::command]
pub fn snapshot_put(app: tauri::AppHandle, hash: String, files: BTreeMap<String, String>, t: f64) -> Result<(), String> {
  put_at(&records_of(&app), &hash, files, t)
}

#[tauri::command]
pub fn snapshot_get(app: tauri::AppHandle, hash: String) -> Result<Option<Snapshot>, String> {
  get_at(&records_of(&app), &hash)
}

#[tauri::command]
pub fn snapshots_clear(app: tauri::AppHandle) -> Result<(), String> {
  clear_at(&records_of(&app))
}
