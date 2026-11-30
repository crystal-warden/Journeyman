//! The ledger's file in app data, and the commands the webview reaches it through.
//!
//! `app_data_dir/ledger/forest.json` holds this device's lineage id and the forest. Every write
//! goes to a temporary file first, is flushed, and is renamed over the old one, so a crash mid-write leaves the
//! previous ledger, never half of one; the file it replaces is kept first as `forest.json.bak`, and a damaged
//! `forest.json` is set aside and restored from that copy. One lock serializes every read-modify-write.

use super::chain::{self, AppendInput, Forest, SessionRecord};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

static LEDGER_LOCK: Mutex<()> = Mutex::new(());

/// The event kinds the app observes (chain.ts `EventKind`). A kind outside this list is refused,
/// so the ledger only ever holds the kinds a verifier knows how to read.
pub const EVENT_KINDS: [&str; 6] = ["compile_ok", "compile_failed", "quiz_graded", "exercise_passed", "flow_step", "workspace_commit"];

const MAX_EVENTS: usize = 5_000;
const MAX_TEXT: usize = 4_096;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerFile {
  pub version: u32,
  pub lineage_id: String,
  /// Set once the webview's localStorage ledger has been adopted (or there was none to adopt), so
  /// the import runs once and a later, emptied ledger is never refilled from a stale copy.
  #[serde(default)]
  pub adopted: bool,
  #[serde(default)]
  pub lineages: Forest,
}

pub fn ledger_path(base: &Path) -> PathBuf {
  base.join("ledger").join("forest.json")
}

/// A fresh lineage id: 32 hex characters. Uniqueness, not secrecy, is the requirement: it keeps
/// two devices' chains apart in a merged forest. `RandomState` is seeded from the OS per process.
fn mint_lineage_id() -> String {
  use std::hash::{BuildHasher, Hasher};
  let mut h = Sha256::new();
  for _ in 0..2 {
    let mut s = std::collections::hash_map::RandomState::new().build_hasher();
    s.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
    h.update(s.finish().to_le_bytes());
  }
  h.update(std::process::id().to_le_bytes());
  crate::encoding::hex(&h.finalize()[..16])
}

/// The copy of the ledger written just before each replacement of it.
pub fn backup_path(path: &Path) -> PathBuf {
  path.with_file_name("forest.json.bak")
}

fn parse(bytes: &[u8]) -> Result<LedgerFile, String> {
  serde_json::from_slice(bytes).map_err(|e| e.to_string())
}

pub fn load(path: &Path) -> Result<LedgerFile, String> {
  match std::fs::read(path) {
    Ok(bytes) => match parse(&bytes) {
      Ok(file) => Ok(file),
      Err(e) => repair_from_backup(path, &e),
    },
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(LedgerFile { version: 1, lineage_id: mint_lineage_id(), adopted: false, lineages: Forest::new() }),
    Err(e) => Err(e.to_string()),
  }
}

/// The ledger file is damaged: use the copy saved before the last change. The damaged file is set aside (kept, with a time
/// stamp), the copy is put in its place, and the learner is told once. With no usable copy the file is left untouched and
/// the load fails, as it always did: a new chain is never started in silence.
fn repair_from_backup(path: &Path, damaged: &str) -> Result<LedgerFile, String> {
  use crate::platform::{atomic_file, quarantine};
  let backup = backup_path(path);
  let restored = std::fs::read(&backup).map_err(|e| e.to_string()).and_then(|bytes| parse(&bytes).map(|file| (bytes, file)));
  match restored {
    Ok((bytes, file)) => {
      let aside = quarantine::set_aside(path).map_err(|e| format!("the ledger file could not be read ({damaged}) and could not be set aside ({e}); it was left untouched"))?;
      atomic_file::write_atomic(path, &bytes).map_err(|e| e.to_string())?;
      quarantine::note(
        "your ledger",
        format!(
          "The ledger file was damaged ({damaged}). The copy saved before the last change was restored, so the most recent session may be missing. The damaged file was kept as {}.",
          aside.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
        ),
      );
      Ok(file)
    }
    Err(why) => Err(format!("the ledger file could not be read ({damaged}) and there is no usable backup ({why}); it was left untouched")),
  }
}

pub fn save(path: &Path, file: &LedgerFile) -> Result<(), String> {
  let dir = path.parent().ok_or("ledger path has no parent")?;
  std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  let text = serde_json::to_string(file).map_err(|e| e.to_string())?;
  // The file as it is now, which loaded cleanly, is kept as the backup before it is replaced. A failure to make the
  // copy never blocks the save: the copy only matters if the new file is later damaged.
  if let Ok(current) = std::fs::read(path) {
    if parse(&current).is_ok() {
      if let Err(e) = crate::platform::atomic_file::write_atomic(&backup_path(path), &current) {
        log::warn!("the ledger backup could not be written: {e}");
      }
    }
  }
  crate::platform::atomic_file::write_atomic(path, text.as_bytes()).map_err(|e| e.to_string())
}

fn check_input(input: &AppendInput) -> Result<(), String> {
  if input.events.is_empty() {
    return Err("an empty session is not recorded".into());
  }
  // The webview's own events are bounded before the backend's observations join them (append_with), so a
  // session may hold both bounds' worth; a tighter limit here would refuse the merged session on every retry.
  if input.events.len() > 2 * MAX_EVENTS {
    return Err(format!("a session holds at most {} events", 2 * MAX_EVENTS));
  }
  if input.chapter_id.len() > MAX_TEXT || input.flow_hash.len() > MAX_TEXT {
    return Err("chapter id or flow hash too long".into());
  }
  for e in &input.events {
    if !EVENT_KINDS.contains(&e.kind.as_str()) {
      return Err(format!("unknown event kind {:?}", e.kind));
    }
    let long = |s: &Option<String>| s.as_ref().is_some_and(|s| s.len() > MAX_TEXT);
    if long(&e.chapter_id) || long(&e.artifact_hash) || long(&e.detail) {
      return Err("event field too long".into());
    }
  }
  Ok(())
}

/// Append one session to this device's lineage and persist it.
pub fn append_at(path: &Path, input: AppendInput) -> Result<SessionRecord, String> {
  append_with(path, input, Vec::new())
}

/// Append a session made of the webview's reported events and the backend's own observations (see
/// observed.rs): the record holds compile outcomes only as the backend saw them.
pub fn append_with(path: &Path, mut input: AppendInput, observed: Vec<chain::WorkEvent>) -> Result<SessionRecord, String> {
  if input.events.len() > MAX_EVENTS {
    return Err(format!("a session holds at most {MAX_EVENTS} events"));
  }
  input.events = super::observed::witnessed(input.events, observed, &mut input.started, &mut input.ended);
  check_input(&input)?;
  let _guard = LEDGER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
  let mut file = load(path)?;
  let local = file.lineage_id.clone();
  let ledger_dir = path.parent().ok_or("ledger path has no parent")?;
  let key = super::device_key::load_or_create_device_key(ledger_dir)?;
  let records = file.lineages.entry(local.clone()).or_default();
  let mut record = chain::append(records, input, &local);
  super::device_key::sign_with(&mut record, &key, ledger_dir)?;
  records.push(record.clone());
  save(path, &file)?;
  Ok(record)
}

/// Adopt the webview's localStorage ledger, once. Only an untouched backend ledger adopts: once
/// this device has written here, or adopted before, the call is a no-op that reports the state.
/// The webview's lineage id is kept, so its records stay this device's chain.
pub fn adopt_at(path: &Path, lineage_id: Option<String>, lineages: Forest) -> Result<LedgerFile, String> {
  let _guard = LEDGER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
  let mut file = load(path)?;
  if file.adopted || file.lineages.values().any(|r| !r.is_empty()) {
    file.adopted = true;
    save(path, &file)?;
    return Ok(file);
  }
  if let Some(id) = lineage_id.filter(|id| !id.is_empty() && id.len() <= 128) {
    file.lineage_id = id;
  }
  file.lineages = lineages;
  file.adopted = true;
  save(path, &file)?;
  Ok(file)
}

/// Replace the forest with a merged one (bundle import). Other devices' lineages are taken as
/// given; this device's own lineage may only grow: the current chain must be a prefix of the new
/// one, so an import can add sessions but never rewrite or drop the ones recorded here.
pub fn replace_lineages_at(path: &Path, lineages: Forest) -> Result<LedgerFile, String> {
  let _guard = LEDGER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
  let mut file = load(path)?;
  let current = file.lineages.get(&file.lineage_id).cloned().unwrap_or_default();
  let incoming = lineages.get(&file.lineage_id).cloned().unwrap_or_default();
  if !chain::is_prefix(&current, &incoming) {
    return Err("the import would rewrite or drop sessions this device recorded; nothing was changed".into());
  }
  file.lineages = lineages;
  save(path, &file)?;
  Ok(file)
}

pub fn clear_at(path: &Path) -> Result<(), String> {
  let _guard = LEDGER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
  crate::fsutil::remove_dir_all_if_present(path.parent().ok_or("ledger path has no parent")?)
}

fn path_of(app: &tauri::AppHandle) -> PathBuf {
  ledger_path(&crate::workspace::app_data_base(app))
}

/// The whole ledger: this device's lineage id, whether the webview's copy has been adopted, and
/// the forest. Read-only; a fresh install's minted id is persisted on its first write.
#[tauri::command]
pub fn ledger_state(app: tauri::AppHandle) -> Result<LedgerFile, String> {
  let _guard = LEDGER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
  let path = path_of(&app);
  let file = load(&path)?;
  if !path.exists() {
    save(&path, &file)?; // pin the minted lineage id, so every later read agrees
  }
  Ok(file)
}

#[tauri::command]
pub fn ledger_append(app: tauri::AppHandle, input: AppendInput) -> Result<SessionRecord, String> {
  let observed = super::observed::take();
  append_with(&path_of(&app), input, observed.clone()).inspect_err(|_| super::observed::restore(observed))
}

#[tauri::command]
pub fn ledger_adopt(app: tauri::AppHandle, lineage_id: Option<String>, lineages: Forest) -> Result<LedgerFile, String> {
  adopt_at(&path_of(&app), lineage_id, lineages)
}

#[tauri::command]
pub fn ledger_replace_lineages(app: tauri::AppHandle, lineages: Forest) -> Result<LedgerFile, String> {
  replace_lineages_at(&path_of(&app), lineages)
}

#[tauri::command]
pub fn ledger_clear(app: tauri::AppHandle) -> Result<(), String> {
  super::observed::clear();
  clear_at(&path_of(&app))
}

