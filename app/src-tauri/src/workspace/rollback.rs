//! The learner's own last working version, so a learner whose program has stopped working can put it back.
//!
//! From Act III on the learner builds one program across many lessons, so a mistake in one lesson carries into the
//! next. The rule (2026-10-25): a stuck learner may go back to the working version they wrote themselves,
//! never forward to work the pack wrote for them. So the app keeps, per lesson, the learner's files as they were
//! when a full test run passed, and a rollback restores those and nothing else.
//!
//! - **What is kept.** The files the learner owns: everything in the workspace except the pack's tests (the gate
//!   and retired paths of the portfolio index, passed in as `exclude`), the archive, the app's plumbing, dot
//!   folders, and build output (`target/`, `__pycache__/`, `*.pyc`). Tests the learner wrote are their work and
//!   are kept.
//! - **When.** Copied aside when a full test run starts (`stage`), and kept only when that run passes (`commit`),
//!   so the snapshot is the bytes the passing run ran, not what the editor saved while it ran.
//! - **Where.** `.journeyman/rollback/<lessonId>/` inside the workspace: app plumbing, never listed or editable in
//!   the app, it moves and is deleted with the workspace it belongs to, so one workspace can never be rolled back
//!   to another's files. A layout migration clears it (`portfolio::migrate_layout`): the old layout's files would
//!   not fit the new one.
//! - **Restore.** Any learner file the snapshot would replace is first copied to `archive/<label>/<path>`, and a
//!   learner file added since is moved there, the same visible folder adopting a checkpoint uses, so a rollback
//!   never destroys work. The pack's tests are not touched.

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};

/// Where the snapshots live, relative to the workspace.
pub const ROLLBACK_DIR: &str = ".journeyman/rollback";
/// The run in progress's copy, kept only if the run passes.
const STAGED: &str = "_staged";
const META: &str = "meta.json";
const FILES: &str = "files";
/// A workspace the learner built by hand is small; one this size holds data or output, not a program.
const MAX_FILES: usize = 2_000;
const MAX_BYTES: u64 = 20 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SnapshotMeta {
  /// The lesson whose files the workspace held when the run passed (empty while staged).
  pub lesson: String,
  /// Unix seconds when the passing run started.
  pub taken: u64,
  pub files: Vec<String>,
  /// Ties a staged copy to the run that made it, so a second run's copy is never kept for the first run's pass.
  #[serde(default)]
  pub token: String,
}

/// What a rollback did, so the panel and the terminal can say it plainly.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct RollbackReport {
  /// Files put back from the snapshot.
  pub restored: Vec<String>,
  /// The learner's versions copied aside before being replaced (the archive paths).
  pub archived: Vec<String>,
  /// Files added since the snapshot, moved into the archive (the archive paths).
  pub moved: Vec<String>,
  /// Already as the snapshot has them.
  pub unchanged: Vec<String>,
}

/// `.journeyman/rollback`, refused when a learner's program has put a link anywhere on the way (fs::no_link_path).
fn rollback_root(ws: &Path) -> Result<PathBuf, String> {
  super::fs::no_link_path(ws, ROLLBACK_DIR)
}

/// A lesson id names a folder: a plain, bounded identifier, never a path or the staging folder.
fn lesson_ok(lesson: &str) -> bool {
  !lesson.is_empty()
    && lesson.len() <= 128
    && !lesson.starts_with('_')
    && !lesson.starts_with('.')
    && lesson.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c))
}

/// The learner's files, workspace-relative and sorted. Paths the workspace validator refuses are left out: the app
/// cannot write them back.
pub fn learner_files(
  ws: &Path,
  exclude: &[String],
  validate_path: impl Fn(&str) -> Result<(), String>,
) -> Vec<String> {
  let exclude: BTreeSet<&str> = exclude.iter().map(String::as_str).collect();
  let mut out = Vec::new();
  let mut stack = vec![ws.to_path_buf()];
  while let Some(dir) = stack.pop() {
    let Ok(entries) = std::fs::read_dir(&dir) else { continue };
    for entry in entries.flatten() {
      let path = entry.path();
      let name = entry.file_name().to_string_lossy().into_owned();
      let Ok(meta) = path.symlink_metadata() else { continue };
      let rel = path.strip_prefix(ws).unwrap_or(&path).to_string_lossy().replace('\\', "/");
      if name.starts_with('.') || name == "__pycache__" || name.ends_with(".pyc") || name.ends_with(".dSYM") {
        continue;
      }
      if dir == ws && (name == "archive" || super::fs::WORKSPACE_INTERNAL.contains(&name.as_str())) {
        continue;
      }
      if meta.is_dir() {
        if name == "target" && path.join("CACHEDIR.TAG").exists() {
          continue;
        }
        stack.push(path);
      } else if meta.is_file() && !exclude.contains(rel.as_str()) && validate_path(&rel).is_ok() {
        out.push(rel);
      }
    }
  }
  out.sort();
  out
}

fn copy_file(from: &Path, to: &Path) -> Result<(), String> {
  if let Some(parent) = to.parent() {
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
  }
  std::fs::copy(from, to).map(|_| ()).map_err(|e| format!("{}: {e}", from.display()))
}

fn write_meta(dir: &Path, meta: &SnapshotMeta) -> Result<(), String> {
  let text = serde_json::to_string_pretty(meta).map_err(|e| e.to_string())?;
  std::fs::write(dir.join(META), text).map_err(|e| e.to_string())
}

fn read_meta(dir: &Path) -> Option<SnapshotMeta> {
  serde_json::from_str(&std::fs::read_to_string(dir.join(META)).ok()?).ok()
}

/// Copy the learner's files aside as a full test run starts. Replaces any earlier staged copy. Returns the token
/// `commit` and `discard` name it by.
pub fn stage(
  ws: &Path,
  exclude: &[String],
  now: u64,
  token: &str,
  validate_path: impl Fn(&str) -> Result<(), String>,
) -> Result<String, String> {
  let files = learner_files(ws, exclude, validate_path);
  if files.len() > MAX_FILES {
    return Err(format!("{} files is more than a working version keeps ({MAX_FILES})", files.len()));
  }
  let bytes: u64 = files.iter().filter_map(|f| ws.join(f).metadata().ok()).map(|m| m.len()).sum();
  if bytes > MAX_BYTES {
    return Err(format!("{bytes} bytes is more than a working version keeps ({MAX_BYTES})"));
  }
  let staged = rollback_root(ws)?.join(STAGED);
  let _ = std::fs::remove_dir_all(&staged);
  for f in &files {
    copy_file(&ws.join(f), &staged.join(FILES).join(f))?;
  }
  std::fs::create_dir_all(&staged).map_err(|e| e.to_string())?;
  write_meta(&staged, &SnapshotMeta { lesson: String::new(), taken: now, files, token: token.to_string() })?;
  Ok(token.to_string())
}

/// The run that staged `token` passed: its copy becomes `lesson`'s last working version, replacing the earlier one.
/// False when the staged copy is another run's (a later run staged over it) or gone.
pub fn commit(ws: &Path, token: &str, lesson: &str) -> Result<bool, String> {
  if !lesson_ok(lesson) {
    return Err(format!("not a lesson id: {lesson:?}"));
  }
  let root = rollback_root(ws)?;
  let staged = root.join(STAGED);
  let Some(mut meta) = read_meta(&staged) else { return Ok(false) };
  if meta.token != token {
    return Ok(false);
  }
  meta.lesson = lesson.to_string();
  meta.token = String::new();
  write_meta(&staged, &meta)?;
  let dest = root.join(lesson);
  let _ = std::fs::remove_dir_all(&dest);
  std::fs::rename(&staged, &dest).map_err(|e| e.to_string())?;
  Ok(true)
}

/// The run that staged `token` did not pass: its copy goes.
pub fn discard(ws: &Path, token: &str) {
  let Ok(root) = rollback_root(ws) else { return };
  let staged = root.join(STAGED);
  if read_meta(&staged).is_some_and(|m| m.token == token) {
    let _ = std::fs::remove_dir_all(&staged);
  }
}

/// The most recent working version of any lesson, or None before any full test run has passed.
pub fn latest(ws: &Path) -> Option<SnapshotMeta> {
  let entries = std::fs::read_dir(rollback_root(ws).ok()?).ok()?;
  entries
    .flatten()
    .filter(|e| lesson_ok(&e.file_name().to_string_lossy()))
    .filter_map(|e| read_meta(&e.path()))
    .max_by_key(|m| m.taken)
}

/// Put `lesson`'s working version back. Every learner file it replaces is copied to `archive/<label>/` first, and
/// every learner file added since is moved there; the pack's files (`exclude`) are not touched.
pub fn restore(
  ws: &Path,
  lesson: &str,
  label: &str,
  exclude: &[String],
  validate_path: impl Fn(&str) -> Result<(), String> + Copy,
) -> Result<RollbackReport, String> {
  if !lesson_ok(lesson) {
    return Err(format!("not a lesson id: {lesson:?}"));
  }
  validate_path(&format!("archive/{label}"))?;
  let snap = rollback_root(ws)?.join(lesson);
  let meta = read_meta(&snap).ok_or("no working version is kept for that lesson")?;
  let excluded: BTreeSet<&str> = exclude.iter().map(String::as_str).collect();
  let keep: Vec<&String> = meta.files.iter().filter(|f| !excluded.contains(f.as_str())).collect();
  // Validate everything, and check every saved file is there, before anything moves.
  for f in &keep {
    validate_path(f)?;
    super::fs::no_link_path(ws, f)?;
    super::fs::no_link_path(ws, &archive_rel(label, f))?;
    if !snap.join(FILES).join(f).is_file() {
      return Err(format!("the working version is missing {f}"));
    }
  }
  let current = learner_files(ws, exclude, validate_path);
  for f in &current {
    super::fs::no_link_path(ws, &archive_rel(label, f))?;
  }
  let saved: BTreeSet<&str> = keep.iter().map(|f| f.as_str()).collect();
  let archive = |f: &str| archive_rel(label, f);
  let mut report = RollbackReport::default();
  for f in current.iter().filter(|f| !saved.contains(f.as_str())) {
    let to = super::fs::no_link_path(ws, &archive(f))?;
    if let Some(parent) = to.parent() {
      std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    // A rename keeps the bytes in one place; across devices (never within one workspace, but cheap to allow) copy.
    if std::fs::rename(ws.join(f), &to).is_err() {
      copy_file(&ws.join(f), &to)?;
      std::fs::remove_file(ws.join(f)).map_err(|e| e.to_string())?;
    }
    report.moved.push(archive(f));
  }
  for f in keep {
    let from = snap.join(FILES).join(f);
    let target = super::fs::no_link_path(ws, f)?;
    let old = std::fs::read(&target).ok();
    if old.as_deref() == std::fs::read(&from).ok().as_deref() {
      report.unchanged.push(f.clone());
      continue;
    }
    if old.is_some() {
      copy_file(&target, &super::fs::no_link_path(ws, &archive(f))?)?;
      report.archived.push(archive(f));
    }
    copy_file(&from, &target)?;
    report.restored.push(f.clone());
  }
  Ok(report)
}

/// Remove every snapshot (a layout migration: the old layout's files do not fit the new one).
pub fn clear(ws: &Path) {
  if let Ok(root) = rollback_root(ws) {
    let _ = std::fs::remove_dir_all(root);
  }
}

fn archive_rel(label: &str, f: &str) -> String {
  format!("archive/{label}/{f}")
}

fn unix_now() -> u64 {
  std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

#[tauri::command]
pub(crate) fn rollback_stage(app: tauri::AppHandle, exclude: Vec<String>) -> Result<String, String> {
  let ws = super::fs::get_workspace_dir(&app)?;
  let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
  stage(&ws, &exclude, unix_now(), &format!("{nanos:x}"), super::fs::validate_workspace_rel_path)
}

#[tauri::command]
pub(crate) fn rollback_commit(app: tauri::AppHandle, token: String, lesson: String) -> Result<bool, String> {
  commit(&super::fs::get_workspace_dir(&app)?, &token, &lesson)
}

#[tauri::command]
pub(crate) fn rollback_discard(app: tauri::AppHandle, token: String) -> Result<(), String> {
  discard(&super::fs::get_workspace_dir(&app)?, &token);
  Ok(())
}

#[tauri::command]
pub(crate) fn rollback_latest(app: tauri::AppHandle) -> Result<Option<SnapshotMeta>, String> {
  Ok(latest(&super::fs::get_workspace_dir(&app)?))
}

#[tauri::command]
pub(crate) fn rollback_restore(
  app: tauri::AppHandle,
  lesson: String,
  archive_label: String,
  exclude: Vec<String>,
) -> Result<RollbackReport, String> {
  restore(&super::fs::get_workspace_dir(&app)?, &lesson, &archive_label, &exclude, super::fs::validate_workspace_rel_path)
}

#[cfg(test)]
mod tests {
  use super::*;

  fn ws(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("jm_rollback_{name}_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
  }
  fn put(d: &Path, rel: &str, text: &str) {
    let p = d.join(rel);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, text).unwrap();
  }
  fn read(d: &Path, rel: &str) -> String {
    std::fs::read_to_string(d.join(rel)).unwrap()
  }
  fn ok(p: &str) -> Result<(), String> {
    super::super::fs::validate_workspace_rel_path(p)
  }
  fn gates() -> Vec<String> {
    vec!["gates/test_week.py".to_string()]
  }

  #[test]
  fn only_the_learners_own_files_are_kept() {
    let d = ws("own");
    put(&d, "qdesk/totals.py", "def total(): return 3\n");
    put(&d, "tests/test_mine.py", "# a test the learner wrote\n");
    put(&d, "gates/test_week.py", "# the pack's gate\n");
    put(&d, "archive/act1-x/qdesk/totals.py", "# archived\n");
    put(&d, ".journeyman/layout", "portfolio-1\n");
    put(&d, "qdesk/__pycache__/totals.cpython-314.pyc", "bytecode");
    put(&d, "notes with spaces.txt", "the app cannot write this name back\n");
    assert_eq!(learner_files(&d, &gates(), ok), vec!["qdesk/totals.py", "tests/test_mine.py"]);
    let _ = std::fs::remove_dir_all(&d);
  }

  #[test]
  fn a_snapshot_is_kept_only_for_the_run_that_passed() {
    let d = ws("commit");
    put(&d, "qdesk/totals.py", "v1\n");
    stage(&d, &gates(), 100, "run-a", ok).unwrap();
    // The learner saves while the run is going: the snapshot is what the run ran.
    put(&d, "qdesk/totals.py", "v2, saved mid-run\n");
    assert!(commit(&d, "run-a", "tut-03").unwrap());
    let meta = latest(&d).unwrap();
    assert_eq!((meta.lesson.as_str(), meta.taken, meta.files.clone()), ("tut-03", 100, vec!["qdesk/totals.py".to_string()]));
    assert_eq!(read(&d, ".journeyman/rollback/tut-03/files/qdesk/totals.py"), "v1\n");
    // A failing run's copy goes; a stale token never replaces a newer run's copy.
    stage(&d, &gates(), 200, "run-b", ok).unwrap();
    assert!(!commit(&d, "run-a", "tut-03").unwrap());
    discard(&d, "run-b");
    assert!(!d.join(".journeyman/rollback/_staged").exists());
    assert_eq!(latest(&d).unwrap().taken, 100);
    // A later lesson's pass is the latest; the earlier lesson's is still kept.
    stage(&d, &gates(), 300, "run-c", ok).unwrap();
    assert!(commit(&d, "run-c", "tut-04").unwrap());
    assert_eq!(latest(&d).unwrap().lesson, "tut-04");
    assert!(d.join(".journeyman/rollback/tut-03/meta.json").exists());
    assert!(commit(&d, "x", "../escape").is_err());
    let _ = std::fs::remove_dir_all(&d);
  }

  #[test]
  fn a_rollback_archives_first_and_never_touches_the_packs_tests() {
    let d = ws("restore");
    put(&d, "qdesk/totals.py", "def total(): return 3\n");
    put(&d, "qdesk/same.py", "unchanged\n");
    put(&d, "gates/test_week.py", "# gate as delivered\n");
    stage(&d, &gates(), 100, "t", ok).unwrap();
    commit(&d, "t", "tut-03").unwrap();
    // The learner breaks one file, adds another, and the next lesson's gate arrives.
    put(&d, "qdesk/totals.py", "def total(: broken\n");
    put(&d, "qdesk/extra.py", "import nowhere\n");
    put(&d, "gates/test_week.py", "# the next lesson's gate\n");
    let r = restore(&d, "tut-03", "rollback-20261025-101500", &gates(), ok).unwrap();
    assert_eq!(r.restored, vec!["qdesk/totals.py"]);
    assert_eq!(r.archived, vec!["archive/rollback-20261025-101500/qdesk/totals.py"]);
    assert_eq!(r.moved, vec!["archive/rollback-20261025-101500/qdesk/extra.py"]);
    assert_eq!(r.unchanged, vec!["qdesk/same.py"]);
    assert_eq!(read(&d, "qdesk/totals.py"), "def total(): return 3\n");
    assert_eq!(read(&d, "archive/rollback-20261025-101500/qdesk/totals.py"), "def total(: broken\n");
    assert_eq!(read(&d, "archive/rollback-20261025-101500/qdesk/extra.py"), "import nowhere\n");
    assert!(!d.join("qdesk/extra.py").exists());
    assert_eq!(read(&d, "gates/test_week.py"), "# the next lesson's gate\n");
    // No snapshot, or a bad label: refused before anything moves.
    assert!(restore(&d, "tut-99", "rollback-x", &gates(), ok).is_err());
    assert!(restore(&d, "tut-03", "../out", &gates(), ok).is_err());
    let _ = std::fs::remove_dir_all(&d);
  }
}
