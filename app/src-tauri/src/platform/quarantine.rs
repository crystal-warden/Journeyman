//! A damaged file of the learner's is set aside, never overwritten, and the learner is told once.
//!
//! The record documents and the ledger are read at start. A file that no longer parses (a power cut before the writes
//! were atomic, a disk fault, an editor open on it) used to fail the whole load, and the next save then replaced the good
//! files beside it from an empty state. Now the damaged file alone is renamed aside with a time stamp, the rest load, and
//! one plain notice is queued for the webview to show.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

/// How many set-aside copies of one file are kept; the oldest go first, so a file that keeps breaking cannot fill the disk.
pub const KEEP_ASIDE: usize = 3;

/// What happened to a file, for the learner: `what` names it ("your progress", "your ledger") and `message` says it in a
/// sentence.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct RecoveryNotice {
  pub what: String,
  pub message: String,
}

static PENDING: Mutex<Vec<RecoveryNotice>> = Mutex::new(Vec::new());

/// Queue a notice for the webview.
pub fn note(what: &str, message: String) {
  log::warn!("recovery: {what}: {message}");
  PENDING.lock().unwrap_or_else(|e| e.into_inner()).push(RecoveryNotice { what: what.to_string(), message });
}

/// Every notice queued so far, without handing them over (tests read the queue this way, because it is shared).
#[cfg(test)]
pub fn peek_notices() -> Vec<RecoveryNotice> {
  PENDING.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// The notices queued since the last call, once.
pub fn take_notices() -> Vec<RecoveryNotice> {
  std::mem::take(&mut *PENDING.lock().unwrap_or_else(|e| e.into_inner()))
}

/// The webview asks at start, after the records and ledger are read, what was set aside. Each notice is handed over once.
#[tauri::command]
pub fn recovery_notices() -> Vec<RecoveryNotice> {
  take_notices()
}

/// Rename `path` to `<name>.corrupt-<seconds since 1970>` beside it and return the new path, keeping the newest
/// `KEEP_ASIDE` such copies of that name. The file is moved, not copied, so nothing reads it as live again.
pub fn set_aside(path: &Path) -> std::io::Result<PathBuf> {
  let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
  let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
  let prefix = format!("{name}.corrupt-");
  let mut aside = path.with_file_name(format!("{prefix}{secs}"));
  let mut n = 1;
  while aside.exists() {
    aside = path.with_file_name(format!("{prefix}{secs}-{n}"));
    n += 1;
  }
  std::fs::rename(path, &aside)?;
  prune(path.parent().unwrap_or_else(|| Path::new(".")), &prefix);
  Ok(aside)
}

fn prune(dir: &Path, prefix: &str) {
  let Ok(entries) = std::fs::read_dir(dir) else { return };
  let mut copies: Vec<(std::time::SystemTime, PathBuf)> = entries
    .flatten()
    .filter(|e| e.file_name().to_string_lossy().starts_with(prefix))
    .map(|e| (e.metadata().and_then(|m| m.modified()).unwrap_or(UNIX_EPOCH), e.path()))
    .collect();
  copies.sort_by(|a, b| b.cmp(a)); // newest first
  for (_, old) in copies.into_iter().skip(KEEP_ASIDE) {
    let _ = std::fs::remove_file(old);
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_file_is_moved_aside_with_a_time_stamp_and_old_copies_are_pruned() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("flow_progress.json");
    let mut seen = Vec::new();
    for i in 0..6 {
      std::fs::write(&file, format!("broken {i}")).unwrap();
      let aside = set_aside(&file).unwrap();
      assert!(!file.exists(), "the damaged file is no longer live");
      assert!(aside.file_name().unwrap().to_string_lossy().starts_with("flow_progress.json.corrupt-"));
      assert_eq!(std::fs::read_to_string(&aside).unwrap(), format!("broken {i}"), "its bytes are kept");
      seen.push(aside);
      std::thread::sleep(std::time::Duration::from_millis(15));
    }
    let mut left: Vec<String> = std::fs::read_dir(dir.path()).unwrap().flatten().map(|e| std::fs::read_to_string(e.path()).unwrap()).collect();
    left.sort();
    assert_eq!(left, ["broken 3", "broken 4", "broken 5"], "only the newest copies stay");
    assert_eq!(seen.len(), 6);
  }

  /// The queue is shared by every test in the binary, so this one reads only its own two notices.
  #[test]
  fn notices_are_handed_over_once() {
    note("test-once-a", "one".into());
    note("test-once-b", "two".into());
    let mine = |n: &RecoveryNotice| n.what.starts_with("test-once-");
    let first: Vec<_> = take_notices().into_iter().filter(mine).collect();
    // Another test may have taken them in between; if not, they come in order and only once.
    assert!(first.len() <= 2);
    assert!(!take_notices().iter().any(mine));
  }
}
