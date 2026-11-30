//! Leftovers of work that was interrupted, removed at start.
//!
//! A model download that failed or was killed leaves `<model>.gguf.part` (up to 17 GB), a toolchain download leaves
//! `.download_<archive>`, and a learner's program leaves what it wrote to `$TMPDIR` (`<workspace>/.journeyman/tmp`). Nothing
//! reads them again, and they stay on the disk for good. These sweeps remove only what the app itself names, only files
//! older than a few minutes (so a download or a program that is running now is never touched), and never follow a link.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Younger than this, a file may belong to something running now.
pub const MIN_AGE: Duration = Duration::from_secs(5 * 60);

fn old_enough(path: &Path, now: SystemTime, min_age: Duration) -> bool {
  std::fs::symlink_metadata(path)
    .and_then(|m| m.modified())
    .map(|modified| now.duration_since(modified).map(|age| age >= min_age).unwrap_or(false))
    .unwrap_or(false)
}

/// Remove the regular files directly in `dir` whose names `owns` accepts and that are at least `min_age` old. Returns the
/// paths removed. A link, a folder or a file that cannot be removed is left.
pub fn sweep_files(dir: &Path, owns: impl Fn(&str) -> bool, now: SystemTime, min_age: Duration) -> Vec<PathBuf> {
  let mut removed = Vec::new();
  let Ok(entries) = std::fs::read_dir(dir) else { return removed };
  for entry in entries.flatten() {
    let name = entry.file_name().to_string_lossy().into_owned();
    let path = entry.path();
    let is_file = entry.file_type().map(|t| t.is_file()).unwrap_or(false);
    if is_file && owns(&name) && old_enough(&path, now, min_age) && std::fs::remove_file(&path).is_ok() {
      log::info!("Removed a leftover file: {}", path.display());
      removed.push(path);
    }
  }
  removed
}

/// Remove everything directly inside `dir` (files, folders, links) that is at least `min_age` old, keeping `dir` itself.
/// A link is unlinked, never followed.
pub fn sweep_contents(dir: &Path, now: SystemTime, min_age: Duration) -> Vec<PathBuf> {
  let mut removed = Vec::new();
  let Ok(entries) = std::fs::read_dir(dir) else { return removed };
  for entry in entries.flatten() {
    let path = entry.path();
    if !old_enough(&path, now, min_age) {
      continue;
    }
    let is_real_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
    let done = if is_real_dir { std::fs::remove_dir_all(&path).is_ok() } else { std::fs::remove_file(&path).is_ok() };
    if done {
      removed.push(path);
    }
  }
  removed
}

/// A model download's partial file: `<model>.gguf.part` in the app data folder.
pub fn is_model_partial(name: &str) -> bool {
  name.ends_with(".gguf.part")
}

/// A toolchain download's archive before it is checked and unpacked.
pub fn is_toolchain_download(name: &str) -> bool {
  name.starts_with(".download_")
}

/// The start-up sweep of the app data folder: partial model downloads, and partial toolchain downloads in each pack's
/// `toolchains/<pack>/` folder.
pub fn sweep_app_data(app_data: &Path) -> Vec<PathBuf> {
  let now = SystemTime::now();
  let mut removed = sweep_files(app_data, is_model_partial, now, MIN_AGE);
  if let Ok(packs) = std::fs::read_dir(app_data.join("toolchains")) {
    for pack in packs.flatten() {
      removed.extend(sweep_files(&pack.path(), is_toolchain_download, now, MIN_AGE));
    }
  }
  removed
}

/// The workspace's scratch folder (`$TMPDIR` for learner programs): emptied of what is old. Not while a
/// program is running, because a long run may still be using files it made more than a few minutes ago.
pub fn sweep_workspace_tmp(workspace: &Path, program_running: bool) -> Vec<PathBuf> {
  if program_running {
    return Vec::new();
  }
  // Never through a link a learner's program left on the way: the sweep would empty wherever it points. `target/tmp`
  // is where earlier builds put it on Linux, swept too so an old workspace is tidied.
  let mut removed = Vec::new();
  for rel in [".journeyman/tmp", "target/tmp"] {
    let Ok(scratch) = crate::workspace::fs::no_link_path(workspace, rel) else { continue };
    removed.extend(sweep_contents(&scratch, SystemTime::now(), MIN_AGE));
  }
  removed
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::time::Duration;

  fn age(path: &Path, by: Duration) {
    let when = SystemTime::now() - by;
    let file = std::fs::OpenOptions::new().write(true).open(path).or_else(|_| std::fs::File::open(path)).unwrap();
    file.set_modified(when).unwrap();
  }

  #[test]
  fn only_old_partial_downloads_are_removed_and_nothing_else() {
    let dir = tempfile::tempdir().unwrap();
    let base = dir.path();
    let old_part = base.join("Qwen3-4B-Instruct-2507-Q4_K_M.gguf.part");
    let new_part = base.join("gemma-4-31B_q4_0-it.gguf.part");
    let model = base.join("Qwen3-4B-Instruct-2507-Q4_K_M.gguf");
    let other = base.join("notes.part");
    for f in [&old_part, &new_part, &model, &other] {
      std::fs::write(f, b"x").unwrap();
    }
    for f in [&old_part, &model, &other] {
      age(f, Duration::from_secs(3600));
    }
    // A pack's toolchain folder: an old partial archive goes, a fresh one (a download under way) stays, extracted files stay.
    let tc = base.join("toolchains").join("rust-book");
    std::fs::create_dir_all(tc.join("sysroot")).unwrap();
    let old_dl = tc.join(".download_rust-1.90.0-aarch64-apple-darwin.tar.gz");
    let new_dl = tc.join(".download_rust-1.91.0-aarch64-apple-darwin.tar.gz");
    let keep = tc.join("sysroot").join("keep");
    for f in [&old_dl, &new_dl, &keep] {
      std::fs::write(f, b"x").unwrap();
    }
    for f in [&old_dl, &keep] {
      age(f, Duration::from_secs(3600));
    }

    let removed = sweep_app_data(base);
    assert_eq!(removed.len(), 2, "{removed:?}");
    assert!(!old_part.exists() && !old_dl.exists());
    assert!(new_part.exists() && new_dl.exists(), "a download under way is left alone");
    assert!(model.exists(), "the installed model is never touched");
    assert!(other.exists(), "a file the app does not name is never touched");
    assert!(keep.exists());
  }

  // A folder's modification time can only be set through a handle to it, which Windows does not give to this helper.
  #[cfg(unix)]
  #[test]
  fn the_workspace_scratch_folder_is_emptied_of_old_entries_and_only_when_nothing_runs() {
    let dir = tempfile::tempdir().unwrap();
    let tmp = dir.path().join("target").join("tmp");
    std::fs::create_dir_all(tmp.join("old-dir").join("inner")).unwrap();
    std::fs::write(tmp.join("old-dir").join("inner").join("f"), b"x").unwrap();
    std::fs::write(tmp.join("old-file"), b"x").unwrap();
    std::fs::write(tmp.join("fresh-file"), b"x").unwrap();
    // The files that matter sit outside the scratch folder and must survive.
    std::fs::write(dir.path().join("main.py"), b"print(1)").unwrap();
    std::fs::write(dir.path().join("target").join("keep.txt"), b"x").unwrap();
    age(&tmp.join("old-dir"), Duration::from_secs(3600));
    age(&tmp.join("old-file"), Duration::from_secs(3600));

    assert!(sweep_workspace_tmp(dir.path(), true).is_empty(), "nothing is swept while a program runs");
    assert!(tmp.join("old-file").exists());

    let removed = sweep_workspace_tmp(dir.path(), false);
    assert_eq!(removed.len(), 2, "{removed:?}");
    assert!(!tmp.join("old-dir").exists() && !tmp.join("old-file").exists());
    assert!(tmp.join("fresh-file").exists(), "a file made a moment ago may belong to a running program");
    assert!(tmp.exists(), "the folder itself stays");
    assert!(dir.path().join("main.py").exists() && dir.path().join("target").join("keep.txt").exists());
  }

  #[cfg(unix)]
  #[test]
  fn the_hidden_scratch_folder_is_swept_as_well_as_the_one_earlier_builds_used() {
    let dir = tempfile::tempdir().unwrap();
    let hidden = dir.path().join(".journeyman").join("tmp");
    std::fs::create_dir_all(&hidden).unwrap();
    std::fs::write(hidden.join("old-file"), b"x").unwrap();
    age(&hidden.join("old-file"), Duration::from_secs(3600));
    let removed = sweep_workspace_tmp(dir.path(), false);
    assert_eq!(removed.len(), 1, "{removed:?}");
    assert!(!hidden.join("old-file").exists() && hidden.exists());
  }

  #[cfg(unix)]
  #[test]
  fn a_link_is_unlinked_and_never_followed() {
    let dir = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("precious"), b"x").unwrap();
    let tmp = dir.path().join("target").join("tmp");
    std::fs::create_dir_all(&tmp).unwrap();
    std::os::unix::fs::symlink(outside.path(), tmp.join("link-to-elsewhere")).unwrap();
    // The link itself must read as old for the sweep to act on it.
    let old = SystemTime::now() + MIN_AGE + Duration::from_secs(60);
    let removed = sweep_contents(&tmp, old, MIN_AGE);
    assert_eq!(removed.len(), 1);
    assert!(!tmp.join("link-to-elsewhere").exists());
    assert!(outside.path().join("precious").exists(), "what the link pointed at is untouched");
  }
}
