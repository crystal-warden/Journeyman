pub mod chain;
pub mod device_key;
#[cfg(target_os = "macos")]
pub mod enclave;
pub mod observed;
pub mod store;
pub mod witness_key;

#[cfg(test)]
mod ledger_tests;

pub use store::*;

use std::io::Write;
use std::path::Path;

/// Write a key's file (the device key, the Secure Enclave key's blob, the witness key): a temporary file made
/// owner-only from its creation, flushed to disk, then renamed over the final name, so a crash leaves either no key or
/// a whole one, and no other user can read it at any moment. On Unix the result is checked, and a file that still
/// allows anyone but the owner (a filesystem that ignores the mode) is made owner-only, or the write fails with why.
pub(crate) fn write_secret(path: &Path, text: &str) -> Result<(), String> {
  let dir = path.parent().ok_or("the key path has no folder")?;
  std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  let name = path.file_name().ok_or("the key path has no file name")?;
  let tmp = dir.join(format!("{}.tmp", name.to_string_lossy()));
  let _ = std::fs::remove_file(&tmp); // a mode applies only to a file this call creates
  let mut options = std::fs::OpenOptions::new();
  options.write(true).create_new(true);
  #[cfg(unix)]
  {
    use std::os::unix::fs::OpenOptionsExt;
    options.mode(0o600);
  }
  let mut file = options.open(&tmp).map_err(|e| e.to_string())?;
  file.write_all(text.as_bytes()).and_then(|()| file.sync_all()).map_err(|e| e.to_string())?;
  drop(file);
  std::fs::rename(&tmp, path).map_err(|e| e.to_string())?;
  #[cfg(unix)]
  {
    use std::os::unix::fs::PermissionsExt;
    let mode = std::fs::metadata(path).map_err(|e| e.to_string())?.permissions().mode();
    if mode & 0o077 != 0 {
      std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
        .map_err(|e| format!("the key file {} could not be made readable by its owner only: {e}", path.display()))?;
    }
  }
  Ok(())
}
