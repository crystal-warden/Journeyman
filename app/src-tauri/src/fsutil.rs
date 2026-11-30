//! Small file operations the app repeats, so each rule is written once.

use std::path::Path;

/// Remove a folder and everything in it. A folder that is not there is already removed, so that is success.
pub fn remove_dir_all_if_present(dir: &Path) -> Result<(), String> {
  match std::fs::remove_dir_all(dir) {
    Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
    _ => Ok(()),
  }
}

/// Remove a file. A file that is not there is already removed, so that is success.
pub fn remove_file_if_present(path: &Path) -> Result<(), String> {
  match std::fs::remove_file(path) {
    Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
    _ => Ok(()),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn a_missing_folder_or_file_is_already_removed() {
    let t = tempfile::TempDir::new().unwrap();
    let dir = t.path().join("a/b");
    remove_dir_all_if_present(&dir).unwrap();
    remove_file_if_present(&t.path().join("none.json")).unwrap();
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("f"), "x").unwrap();
    remove_file_if_present(&dir.join("f")).unwrap();
    assert!(!dir.join("f").exists());
    remove_dir_all_if_present(&t.path().join("a")).unwrap();
    assert!(!t.path().join("a").exists());
  }

  #[test]
  fn a_real_failure_is_still_an_error() {
    // remove_file on a folder fails with something other than NotFound.
    let t = tempfile::TempDir::new().unwrap();
    assert!(remove_file_if_present(t.path()).is_err());
  }
}
