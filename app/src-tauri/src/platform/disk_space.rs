//! Small machine fact helper for available disk space.

use std::path::Path;

pub fn get_available_disk_space(path: &Path) -> Result<u64, String> {
    #[cfg(unix)]
    {
        // The path's own bytes: a folder name that is not UTF-8 is still a folder.
        use std::os::unix::ffi::OsStrExt;
        let path_c = std::ffi::CString::new(path.as_os_str().as_bytes()).map_err(|e| e.to_string())?;
        // SAFETY: statvfs is a C struct of integers, so all-zero is valid; the call reads the NUL-terminated path,
        // which lives to the end of the block, and writes only into `stat`.
        let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
        if unsafe { libc::statvfs(path_c.as_ptr(), &mut stat) } == 0 {
            Ok((stat.f_bavail as u64) * (stat.f_frsize as u64))
        } else {
            Err("Failed to query filesystem stats via statvfs".into())
        }
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let wide_path: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let mut free_avail: u64 = 0;
        let mut total_bytes: u64 = 0;
        let mut free_total: u64 = 0;
        // SAFETY: the path is NUL-terminated UTF-16 that lives to the end of the block, and the three out-pointers are
        // to local u64s the call writes for its duration.
        let res = unsafe {
            windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
                wide_path.as_ptr(), &mut free_avail, &mut total_bytes, &mut free_total,
            )
        };
        if res != 0 { Ok(free_avail) } else { Err("Failed to query disk space".into()) }
    }
}

/// The free space to keep beyond what a download or an install writes: the file system's own bookkeeping, the
/// temporary copy, and room for the learner's own work.
pub fn free_space_margin(needed: u64) -> u64 {
    (needed / 10).max(50 * 1024 * 1024)
}

fn megabytes_or_gigabytes(bytes: u64) -> String {
    if bytes >= 1_000_000_000 {
        format!("{:.1} GB", bytes as f64 / 1e9)
    } else {
        format!("{} MB", bytes.div_ceil(1_000_000))
    }
}

/// The plain refusal for `needed` bytes (plus the margin) when only `available` are free, or None when they fit.
pub fn shortfall_message(what: &str, needed: u64, available: u64) -> Option<String> {
    let required = needed.saturating_add(free_space_margin(needed));
    (available < required).then(|| {
        format!(
            "There is not enough free disk space for {what}: it needs {} and {} is free. Free some space and try again.",
            megabytes_or_gigabytes(required),
            megabytes_or_gigabytes(available)
        )
    })
}

/// Refuse when the disk holding `path` has less than `needed` bytes (plus the margin) free. A disk that cannot be
/// measured is not refused: the write itself then fails with the system's own error.
pub fn ensure_free_space(path: &Path, what: &str, needed: u64) -> Result<(), String> {
    match get_available_disk_space(path) {
        Ok(available) => shortfall_message(what, needed, available).map_or(Ok(()), Err),
        Err(_) => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_shortfall_is_told_in_plain_words_and_a_fit_is_not() {
        let gb = 1_000_000_000u64;
        let msg = shortfall_message("the mentor's model", 2 * gb, gb).unwrap();
        assert!(msg.contains("not enough free disk space for the mentor's model"), "{msg}");
        assert!(msg.contains("2.2 GB") && msg.contains("1.0 GB is free"), "{msg}");
        assert!(shortfall_message("x", 2 * gb, 3 * gb).is_none());
        // The margin counts: exactly the size is not enough.
        assert!(shortfall_message("x", 2 * gb, 2 * gb).is_some());
    }

    #[test]
    fn nothing_is_refused_on_a_disk_that_has_room() {
        assert!(ensure_free_space(&std::env::temp_dir(), "a test", 1).is_ok());
        assert!(ensure_free_space(&std::env::temp_dir(), "a test", u64::MAX / 2).is_err());
    }

    #[test]
    fn test_get_available_disk_space() {
        let temp_dir = std::env::temp_dir();
        let avail = get_available_disk_space(&temp_dir);
        assert!(avail.is_ok(), "Failed to get disk space for temp_dir: {:?}", avail.err());
        assert!(avail.unwrap() > 0, "Disk space should be greater than 0");
    }
}
