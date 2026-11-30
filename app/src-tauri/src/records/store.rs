//! The learner's record documents in app data, and the commands the webview reaches them through.
//!
//! Each record kind (flow progress, quiz-set completion, telemetry, ...) is one JSON document,
//! `app_data_dir/records/<name>.json`, under a fixed allow-list of names. Every write goes to a
//! temporary file first and is renamed over the old one, so a crash mid-write leaves the previous
//! document, never half of one. One lock serializes every read-modify-write. The webview keeps a
//! read cache and persists through `records_put`; it can no longer be evicted or rewritten by a
//! page script the way localStorage could.

use serde_json::{Map, Value};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

static RECORDS_LOCK: Mutex<()> = Mutex::new(());

/// The record kinds the webview may store (records/store.ts `RecordName`). A name outside this
/// list is refused, so the webview cannot choose a file name and the directory holds only kinds
/// the app knows how to read.
pub const RECORD_NAMES: [&str; 11] = [
  "flow_progress",
  "quiz_set_complete",
  "time_series_pacing",
  "workspace_snapshots",
  "anchors",
  "scope_telemetry",
  "coverage_telemetry",
  "guard_trail",
  "countersignatures",
  "working_lesson",
  "reading_reach",
];

/// The largest document a write may carry. Unbounded growth of these stores once filled a disk;
/// the bound is generous for any honest record and small enough that a runaway writer is refused
/// with an error the webview can show, rather than filling the volume.
pub const MAX_DOC_BYTES: usize = 8 * 1024 * 1024;

pub fn records_dir(base: &Path) -> PathBuf {
  base.join("records")
}

fn check_name(name: &str) -> Result<(), String> {
  if RECORD_NAMES.contains(&name) {
    Ok(())
  } else {
    Err(format!("unknown record kind {name:?}"))
  }
}

fn doc_path(dir: &Path, name: &str) -> PathBuf {
  dir.join(format!("{name}.json"))
}

/// One document, read on its own. A file that is not valid JSON is set aside beside the others (see
/// platform/quarantine.rs) and reads as absent, with one notice queued for the learner, so one damaged document never
/// stops the rest from loading, and the next save of that name never overwrites a good file with an empty state. A file
/// that cannot be read at all (permissions) is skipped and left exactly where it is.
fn read_doc(dir: &Path, name: &str) -> Option<Value> {
  use crate::platform::quarantine;
  let path = doc_path(dir, name);
  let bytes = match std::fs::read(&path) {
    Ok(bytes) => bytes,
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => return None,
    Err(e) => {
      quarantine::note(
        "your progress",
        format!("The {name} record could not be read ({e}) and was left where it is. Progress of that kind starts empty until it can be read."),
      );
      return None;
    }
  };
  match serde_json::from_slice(&bytes) {
    Ok(value) => Some(value),
    Err(e) => {
      let message = match quarantine::set_aside(&path) {
        Ok(aside) => format!(
          "The {name} record was damaged ({e}). It was set aside as {} and that part of your progress starts empty; everything else loaded normally.",
          aside.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
        ),
        Err(rename_error) => format!(
          "The {name} record was damaged ({e}) and could not be set aside ({rename_error}); it was left where it is."
        ),
      };
      quarantine::note("your progress", message);
      None
    }
  }
}

fn write_doc(dir: &Path, name: &str, value: &Value) -> Result<(), String> {
  let text = serde_json::to_string(value).map_err(|e| e.to_string())?;
  if text.len() > MAX_DOC_BYTES {
    return Err(format!("the {name} record is {} bytes; at most {MAX_DOC_BYTES} are kept", text.len()));
  }
  std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  crate::platform::atomic_file::write_atomic(&doc_path(dir, name), text.as_bytes()).map_err(|e| e.to_string())
}

fn load_all_unlocked(dir: &Path) -> Result<Map<String, Value>, String> {
  let mut out = Map::new();
  for name in RECORD_NAMES {
    if let Some(v) = read_doc(dir, name) {
      out.insert(name.to_string(), v);
    }
  }
  Ok(out)
}

/// Every stored document, by name.
pub fn load_all_at(dir: &Path) -> Result<Map<String, Value>, String> {
  let _guard = RECORDS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
  load_all_unlocked(dir)
}

/// Replace one document.
pub fn put_at(dir: &Path, name: &str, value: &Value) -> Result<(), String> {
  check_name(name)?;
  let _guard = RECORDS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
  write_doc(dir, name, value)
}

/// Adopt the webview's localStorage copies. A name is written only when it has no file yet, so
/// once the backend holds a document, a stale localStorage copy can never replace it, and calling
/// this again changes nothing. Returns the full set, so the caller can check what it holds.
pub fn adopt_at(dir: &Path, docs: Map<String, Value>) -> Result<Map<String, Value>, String> {
  for name in docs.keys() {
    check_name(name)?;
  }
  let _guard = RECORDS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
  for (name, value) in &docs {
    if !doc_path(dir, name).exists() {
      write_doc(dir, name, value)?;
    }
  }
  load_all_unlocked(dir)
}

pub fn clear_at(dir: &Path) -> Result<(), String> {
  let _guard = RECORDS_LOCK.lock().unwrap_or_else(|e| e.into_inner());
  crate::fsutil::remove_dir_all_if_present(dir)
}

fn dir_of(app: &tauri::AppHandle) -> PathBuf {
  records_dir(&crate::workspace::app_data_base(app))
}

#[tauri::command]
pub fn records_load_all(app: tauri::AppHandle) -> Result<Map<String, Value>, String> {
  load_all_at(&dir_of(&app))
}

#[tauri::command]
pub fn records_put(app: tauri::AppHandle, name: String, value: Value) -> Result<(), String> {
  put_at(&dir_of(&app), &name, &value)
}

#[tauri::command]
pub fn records_adopt(app: tauri::AppHandle, docs: Map<String, Value>) -> Result<Map<String, Value>, String> {
  adopt_at(&dir_of(&app), docs)
}

#[tauri::command]
pub fn records_clear(app: tauri::AppHandle) -> Result<(), String> {
  clear_at(&dir_of(&app))
}
