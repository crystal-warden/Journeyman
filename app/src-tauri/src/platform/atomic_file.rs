//! Writing a file so that a crash, a power cut or a full disk never leaves it half-written.
//!
//! `std::fs::write` truncates the target and then writes, so a failure in between leaves the learner's file empty or
//! short. These helpers write the new bytes to a temporary file in the same folder (the same filesystem, so the last step
//! is a rename), flush it to the disk, and only then put it in place of the old one. Until that rename the old file is
//! exactly as it was, and after it the new one is complete. On Windows the rename replaces an existing file the same way
//! (`std::fs::rename` asks for `MOVEFILE_REPLACE_EXISTING`); a file another program has open for a moment (a virus scanner,
//! an indexer) refuses it, so it is tried again a few times before the write is reported as failed.

use std::fs::{File, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// A hidden sibling of `path` for the new bytes. Hidden so the file tree never lists one left by a crash.
fn temp_sibling(path: &Path) -> PathBuf {
  let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
  let n = COUNTER.fetch_add(1, Ordering::Relaxed);
  path.with_file_name(format!(".{name}.jm-save-{}-{n}.tmp", std::process::id()))
}

/// Replace `path` with whatever `fill` writes, atomically. `fill` gets the temporary file; if it fails, or the flush or
/// the rename does, the temporary file is removed and `path` is untouched. An existing file's permissions carry over.
pub fn write_atomic_with<F>(path: &Path, fill: F) -> std::io::Result<()>
where
  F: FnOnce(&mut File) -> std::io::Result<()>,
{
  let tmp = temp_sibling(path);
  let result = (|| {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    let mut file = options.open(&tmp)?;
    if let Ok(existing) = std::fs::metadata(path) {
      // Best effort: a script the learner made executable stays executable.
      let _ = file.set_permissions(existing.permissions());
    }
    fill(&mut file)?;
    file.flush()?;
    file.sync_all()?;
    drop(file);
    replace(&tmp, path)?;
    sync_parent(path);
    Ok(())
  })();
  if result.is_err() {
    let _ = std::fs::remove_file(&tmp);
  }
  result
}

/// Replace `path` with `bytes`, atomically.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
  write_atomic_with(path, |f| f.write_all(bytes))
}

fn replace(from: &Path, to: &Path) -> std::io::Result<()> {
  #[cfg(windows)]
  {
    for attempt in 0..6 {
      match std::fs::rename(from, to) {
        Err(e) if attempt < 5 && e.kind() == std::io::ErrorKind::PermissionDenied => {
          std::thread::sleep(std::time::Duration::from_millis(40));
        }
        other => return other,
      }
    }
    unreachable!("the last attempt returns")
  }
  #[cfg(not(windows))]
  std::fs::rename(from, to)
}

/// Make the rename itself durable: the folder's entry is flushed too. Best effort, and a no-op where folders cannot be
/// opened for it (Windows).
fn sync_parent(path: &Path) {
  #[cfg(unix)]
  if let Some(parent) = path.parent() {
    if let Ok(dir) = File::open(if parent.as_os_str().is_empty() { Path::new(".") } else { parent }) {
      let _ = dir.sync_all();
    }
  }
  #[cfg(not(unix))]
  let _ = path;
}

/// Why a write failed, in words a learner can act on, from the operating system's error. `what` names the thing that was
/// not saved ("main.py", "your progress").
pub fn explain_write_error(what: &str, error: &std::io::Error) -> String {
  use std::io::ErrorKind;
  let code = error.raw_os_error();
  let reason = if code == Some(ENOSPC) || code == Some(112) || matches!(error.kind(), ErrorKind::StorageFull) {
    "the disk is full. Free some space and save again."
  } else if code == Some(122) || matches!(error.kind(), ErrorKind::QuotaExceeded) {
    "your disk quota is used up. Free some space and save again."
  } else if matches!(error.kind(), ErrorKind::PermissionDenied) {
    "Journeyman is not allowed to write there. Check the folder's permissions."
  } else if matches!(error.kind(), ErrorKind::ReadOnlyFilesystem) {
    "the disk is read-only."
  } else {
    return format!("{what} was not saved: {error}. The copy on disk is unchanged.");
  };
  format!("{what} was not saved: {reason} The copy on disk is unchanged.")
}

/// "No space left on device" on Linux and macOS.
const ENOSPC: i32 = 28;

#[cfg(test)]
mod tests {
  use super::*;

  fn dir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("jm-atomic-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
  }

  fn leftovers(d: &Path) -> Vec<String> {
    std::fs::read_dir(d).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.contains("jm-save")).collect()
  }

  #[test]
  fn a_write_puts_the_new_bytes_in_place_and_leaves_nothing_behind() {
    let d = dir("ok");
    let f = d.join("main.py");
    write_atomic(&f, b"print('one')\n").unwrap();
    write_atomic(&f, b"print('two')\n").unwrap();
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "print('two')\n");
    assert!(leftovers(&d).is_empty());
    let _ = std::fs::remove_dir_all(&d);
  }

  /// The failure the audit named: the disk fills while the file is being written. The learner's file must still be
  /// the old one, whole, and no temporary file may be left.
  #[test]
  fn a_failed_write_leaves_the_old_file_whole() {
    let d = dir("fail");
    let f = d.join("main.py");
    std::fs::write(&f, "the learner's work\n").unwrap();
    let failure = write_atomic_with(&f, |file| {
      file.write_all(b"half of the new con")?;
      Err(std::io::Error::from_raw_os_error(28)) // ENOSPC, as a full disk reports it
    });
    let error = failure.unwrap_err();
    assert_eq!(std::fs::read_to_string(&f).unwrap(), "the learner's work\n", "the old file is untouched");
    assert!(leftovers(&d).is_empty(), "the temporary file is removed");
    assert!(explain_write_error("main.py", &error).contains("the disk is full"), "{}", explain_write_error("main.py", &error));
    let _ = std::fs::remove_dir_all(&d);
  }

  #[test]
  fn a_folder_that_cannot_be_written_fails_without_touching_the_file() {
    let d = dir("nodir");
    let f = d.join("missing-folder").join("main.py");
    let error = write_atomic(&f, b"x").unwrap_err();
    assert!(!f.exists());
    assert!(explain_write_error("main.py", &error).starts_with("main.py was not saved"));
    let _ = std::fs::remove_dir_all(&d);
  }

  #[cfg(unix)]
  #[test]
  fn an_existing_files_permissions_carry_over() {
    use std::os::unix::fs::PermissionsExt;
    let d = dir("mode");
    let f = d.join("run.sh");
    std::fs::write(&f, "#!/bin/sh\n").unwrap();
    std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o755)).unwrap();
    write_atomic(&f, b"#!/bin/sh\necho hi\n").unwrap();
    assert_eq!(std::fs::metadata(&f).unwrap().permissions().mode() & 0o777, 0o755);
    let _ = std::fs::remove_dir_all(&d);
  }

  #[test]
  fn the_errors_a_learner_meets_are_explained() {
    let full = std::io::Error::from_raw_os_error(28);
    assert!(explain_write_error("main.py", &full).contains("disk is full"));
    let denied = std::io::Error::from(std::io::ErrorKind::PermissionDenied);
    assert!(explain_write_error("main.py", &denied).contains("not allowed to write"));
    let other = std::io::Error::other("odd");
    assert!(explain_write_error("main.py", &other).contains("odd"));
  }
}
