//! A per-run disk budget: a bound on how much a single run may leave in the workspace.
//!
//! The per-file `RLIMIT_FSIZE` (`process.rs`) caps ONE file, not the total, so a run that writes many files under the
//! per-file cap filled the workspace anyway (measured: 2 GB in one run). A cgroup's io controller throttles rate, not
//! stored bytes, so it is not a quota either. The smallest sound design that needs no special filesystem is a post-run
//! check: after the run ends, if the workspace is over the run's byte budget, remove the files THIS run wrote (by
//! modification time) largest-first until it is back under, and tell the learner. It never touches a file older than
//! the run, so a learner's earlier work is safe; and because a declared toolchain budget raises the ceiling, a real
//! `cargo` build whose `target/` is legitimately large is not reclaimed out from under itself.
//!
//! This is a backstop, not a hard quota: bytes are written first and reclaimed after, so a run can briefly exceed the
//! budget on disk before the check runs. A hard quota needs a project-quota or loopback filesystem, out of scope here.

use std::path::{Path, PathBuf};
use std::time::SystemTime;

/// What a reclaim did, for the learner's message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reclaimed {
  pub bytes: u64,
  pub files: usize,
}

impl Reclaimed {
  /// The line shown to the learner when a run's output was reclaimed.
  pub fn notice(&self, budget_mb: u64) -> String {
    format!(
      "\n[disk limit: this run wrote more than {} MB to the workspace; {} file(s) it created ({} MB) were removed]\n",
      budget_mb,
      self.files,
      self.bytes / (1024 * 1024),
    )
  }
}

/// A file's modification time comes from the kernel's coarse clock, which lags `SystemTime::now()` by up to a few
/// milliseconds (a tick), so a file a quick run wrote in its first moments could be stamped before the guard's start
/// and escape it. The start is taken this much earlier; a learner's own earlier file touched within these 50 ms of the
/// run is the only one that could be taken for the run's.
const CLOCK_SLACK: std::time::Duration = std::time::Duration::from_millis(50);

/// Created before a run, consulted after it. Records only the start time, the directory and the budget; it does no work
/// and walks nothing until `reclaim` is called, so there is no per-run cost unless the budget is actually exceeded.
pub struct DiskGuard {
  dir: PathBuf,
  budget_bytes: u64,
  /// A file this run wrote that is larger than this is removed whatever the budget (see `for_limits`).
  file_limit_bytes: Option<u64>,
  since: SystemTime,
}

impl DiskGuard {
  /// A guard for `dir` with `budget_mb`; `None` (no guard) when the budget is 0 (unbounded) or the directory is absent.
  pub fn new(dir: &Path, budget_mb: u64) -> Option<DiskGuard> {
    if budget_mb == 0 || !dir.is_dir() {
      return None;
    }
    Some(DiskGuard { dir: dir.to_path_buf(), budget_bytes: budget_mb.saturating_mul(1024 * 1024), file_limit_bytes: None, since: file_clock_now() - CLOCK_SLACK })
  }

  /// The guard for a run under `limits`: its disk budget and, where the system cannot stop one file from growing past
  /// `limits.file_mb` while it is written, that limit as well. Unix stops the write itself (`RLIMIT_FSIZE`, `SIGXFSZ`);
  /// a Windows job has no equivalent, so there a file the run left larger than `file_mb` is removed after it ends,
  /// whether or not the total is over budget. Every path that runs learner code uses this, so no path is unguarded.
  pub fn for_limits(dir: &Path, limits: &crate::sandbox::ResourceLimits) -> Option<DiskGuard> {
    let guard = DiskGuard::new(dir, limits.disk_mb)?;
    Some(if cfg!(windows) { guard.with_file_limit_mb(limits.file_mb) } else { guard })
  }

  /// Also remove any file this run wrote that is larger than `mb` (0: no such limit).
  pub fn with_file_limit_mb(mut self, mb: u64) -> DiskGuard {
    self.file_limit_bytes = (mb > 0).then(|| mb.saturating_mul(1024 * 1024));
    self
  }

  /// The per-file limit, in MiB, if this guard enforces one.
  pub fn file_limit_mb(&self) -> Option<u64> {
    self.file_limit_bytes.map(|b| b / (1024 * 1024))
  }

  pub fn budget_mb(&self) -> u64 {
    self.budget_bytes / (1024 * 1024)
  }

  /// Remove the files this run wrote (modified at or after the run started) that are larger than the per-file limit,
  /// if the guard has one, and then, if the workspace is still over budget, the rest largest-first until it is back
  /// under. Returns what was removed, or `None` if nothing was.
  pub fn reclaim(&self) -> Option<Reclaimed> {
    let mut total: u64 = 0;
    let mut mine: Vec<(PathBuf, u64)> = Vec::new();
    collect(&self.dir, self.since, &mut total, &mut mine);
    let mut reclaimed = Reclaimed { bytes: 0, files: 0 };
    let dir = self.dir.clone();
    let mut remove = |path: &Path, size: u64, total: &mut u64| {
      if remove_beneath(&dir, path).is_ok() {
        *total = total.saturating_sub(size);
        reclaimed.bytes += size;
        reclaimed.files += 1;
        true
      } else {
        false
      }
    };
    if let Some(limit) = self.file_limit_bytes {
      mine.retain(|(path, size)| !(*size > limit && remove(path, *size, &mut total)));
    }
    if total > self.budget_bytes {
      // Remove the run's own largest files first: the fewest deletions to get back under budget.
      mine.sort_by_key(|b| std::cmp::Reverse(b.1));
      for (path, size) in mine {
        if total <= self.budget_bytes {
          break;
        }
        remove(&path, size, &mut total);
      }
    }
    (reclaimed.files > 0).then_some(reclaimed)
  }
}

/// Remove the regular file at `path`, which `collect` found under `root`, without following any symbolic link on the
/// way: each folder between `root` and the file is opened with `O_NOFOLLOW` from the one above it, and the file is
/// unlinked from the last of them only if it is still a regular file. A plain `remove_file(path)` resolves the whole
/// path again, so a process still running in the workspace (another terminal tab's program, a learner's server) that
/// replaced a folder on the path with a link to the home directory between the walk and the removal had the app,
/// which no sandbox confines, delete the file of that name there (`a_swapped_folder_never_sends_the_reclaim_outside`).
#[cfg(unix)]
fn remove_beneath(root: &Path, path: &Path) -> std::io::Result<()> {
  use std::ffi::CString;
  use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
  use std::os::unix::ffi::OsStrExt;
  let refused = || std::io::Error::from_raw_os_error(libc::EPERM);
  let rel = path.strip_prefix(root).map_err(|_| refused())?;
  let mut names = Vec::new();
  for c in rel.components() {
    match c {
      std::path::Component::Normal(n) => names.push(CString::new(n.as_bytes()).map_err(|_| refused())?),
      _ => return Err(refused()),
    }
  }
  let Some((file, dirs)) = names.split_last() else { return Err(refused()) };
  let root_c = CString::new(root.as_os_str().as_bytes()).map_err(|_| refused())?;
  let open_dir = |at: i32, name: &CString, follow: bool| -> std::io::Result<OwnedFd> {
    let flags = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC | if follow { 0 } else { libc::O_NOFOLLOW };
    // SAFETY: openat reads a NUL-terminated name live for the call and returns a new descriptor or -1.
    let fd = unsafe { libc::openat(at, name.as_ptr(), flags) };
    if fd < 0 {
      return Err(std::io::Error::last_os_error());
    }
    // SAFETY: just opened, owned by nothing else.
    Ok(unsafe { OwnedFd::from_raw_fd(fd) })
  };
  // The workspace itself is the app's own path and may sit under a link (macOS /var); only what is below it is the run's.
  let mut dir = open_dir(libc::AT_FDCWD, &root_c, true)?;
  for d in dirs {
    dir = open_dir(dir.as_raw_fd(), d, false)?;
  }
  // SAFETY: fstatat fills one zeroed stack struct; the name is NUL-terminated and live for the call.
  let mut st: libc::stat = unsafe { std::mem::zeroed() };
  if unsafe { libc::fstatat(dir.as_raw_fd(), file.as_ptr(), &mut st, libc::AT_SYMLINK_NOFOLLOW) } != 0 {
    return Err(std::io::Error::last_os_error());
  }
  if st.st_mode & libc::S_IFMT != libc::S_IFREG {
    return Err(refused());
  }
  // SAFETY: as above; removes the name from the folder this function holds open.
  if unsafe { libc::unlinkat(dir.as_raw_fd(), file.as_ptr(), 0) } != 0 {
    return Err(std::io::Error::last_os_error());
  }
  Ok(())
}

/// Windows: a caged run cannot make a link that leaves the workspace (a junction needs write access to its target and
/// a symbolic link a privilege the AppContainer lacks), so the plain removal is kept there.
#[cfg(not(unix))]
fn remove_beneath(_root: &Path, path: &Path) -> std::io::Result<()> {
  std::fs::remove_file(path)
}

/// Now, by the clock file times are stamped with. On Linux that is the kernel's coarse clock, which runs up to a tick
/// behind `SystemTime::now()`: a file the run wrote in its first milliseconds got a modification time before a
/// fine-grained start, was taken for older work and never reclaimed. The coarse clock never runs ahead of a later
/// file time, so every file the run writes is at or after it.
fn file_clock_now() -> SystemTime {
  #[cfg(target_os = "linux")]
  {
    // SAFETY: clock_gettime fills one stack timespec.
    let mut ts: libc::timespec = unsafe { std::mem::zeroed() };
    if unsafe { libc::clock_gettime(libc::CLOCK_REALTIME_COARSE, &mut ts) } == 0 && ts.tv_sec >= 0 {
      return SystemTime::UNIX_EPOCH + std::time::Duration::new(ts.tv_sec as u64, ts.tv_nsec as u32);
    }
  }
  SystemTime::now()
}

/// Walk `dir` without following symlinks: sum every regular file's size into `total`, and record those modified at or
/// after `since` (this run's own output) into `mine`. A file that cannot be read is skipped, never guessed at.
fn collect(dir: &Path, since: SystemTime, total: &mut u64, mine: &mut Vec<(PathBuf, u64)>) {
  let mut stack = vec![dir.to_path_buf()];
  while let Some(d) = stack.pop() {
    let Ok(entries) = std::fs::read_dir(&d) else { continue };
    for entry in entries.flatten() {
      // `symlink_metadata` does not follow links: a symlink is never descended and never counted as its target.
      let Ok(meta) = entry.metadata().and_then(|_| std::fs::symlink_metadata(entry.path())) else { continue };
      let ft = meta.file_type();
      if ft.is_symlink() {
        continue;
      }
      if ft.is_dir() {
        stack.push(entry.path());
      } else if ft.is_file() {
        let size = meta.len();
        *total += size;
        if meta.modified().map(|m| m >= since).unwrap_or(false) {
          mine.push((entry.path(), size));
        }
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::Write;

  fn write(path: &Path, bytes: usize) {
    if let Some(parent) = path.parent() {
      std::fs::create_dir_all(parent).unwrap();
    }
    let mut f = std::fs::File::create(path).unwrap();
    f.write_all(&vec![b'x'; bytes]).unwrap();
  }

  /// The reclaim walks the workspace, then removes. A process still running there swaps a folder on the way to one of
  /// the run's files for a link to a folder outside that holds a file of the same name, after the walk and before the
  /// removal (here, between `collect` and the removal, done by hand). The outside file survives; the run's file, now
  /// moved aside, is untouched too, and nothing is counted as reclaimed.
  #[cfg(unix)]
  #[test]
  fn a_swapped_folder_never_sends_the_reclaim_outside() {
    let dir = crate::test_support::unique_dir("disk_swap_ws");
    let outside = crate::test_support::unique_dir("disk_swap_outside");
    write(&outside.join("big.bin"), 16);
    let guard = DiskGuard::new(&dir, 1).unwrap();
    write(&dir.join("d/big.bin"), 2 * 1024 * 1024);
    let mut total = 0;
    let mut mine = Vec::new();
    collect(&dir, guard.since, &mut total, &mut mine);
    assert_eq!(mine.len(), 1);
    std::fs::rename(dir.join("d"), dir.join("d_moved")).unwrap();
    std::os::unix::fs::symlink(&outside, dir.join("d")).unwrap();
    let removed = remove_beneath(&dir, &mine[0].0);
    assert!(removed.is_err(), "the removal must refuse a path through a link");
    assert!(outside.join("big.bin").exists(), "the file outside the workspace survives");
    assert!(dir.join("d_moved/big.bin").exists());
    // The guard as a whole (walk then remove, here with the link already in place) reclaims the real file.
    assert_eq!(guard.reclaim().map(|r| r.files), Some(1));
    assert!(outside.join("big.bin").exists());
    assert!(!dir.join("d_moved/big.bin").exists());
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_dir_all(&outside);
  }

  #[test]
  fn an_under_budget_run_reclaims_nothing() {
    let dir = crate::test_support::unique_dir("disk_under");
    let guard = DiskGuard::new(&dir, 10).unwrap();
    write(&dir.join("a.txt"), 1024 * 1024); // 1 MB, under the 10 MB budget
    assert_eq!(guard.reclaim(), None, "nothing is removed under budget");
    assert!(dir.join("a.txt").exists());
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn an_over_budget_run_loses_its_own_largest_files_first_and_keeps_older_work() {
    let dir = crate::test_support::unique_dir("disk_over");
    // A file that predates the run: it must survive, even though the directory is over budget.
    write(&dir.join("earlier_work.txt"), 2 * 1024 * 1024);
    // The guard starts after the earlier file exists; sleep a moment so modification times are strictly ordered.
    std::thread::sleep(std::time::Duration::from_millis(1100));
    let guard = DiskGuard::new(&dir, 3).unwrap(); // 3 MB budget
    // This run writes 5 MB across a big and a small file, pushing the total (7 MB) over budget.
    write(&dir.join("nested/big.bin"), 4 * 1024 * 1024);
    write(&dir.join("small.bin"), 1024 * 1024);
    let reclaimed = guard.reclaim().expect("something is reclaimed over budget");
    assert_eq!(reclaimed.files, 1, "only the big file is needed to get back under budget");
    assert_eq!(reclaimed.bytes, 4 * 1024 * 1024);
    assert!(!dir.join("nested/big.bin").exists(), "the run's largest file is removed");
    assert!(dir.join("small.bin").exists(), "a smaller file of the run stays once back under budget");
    assert!(dir.join("earlier_work.txt").exists(), "a file older than the run is never removed");
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn a_file_over_the_per_file_limit_is_removed_even_when_the_total_is_under_budget() {
    let dir = crate::test_support::unique_dir("disk_file_limit");
    write(&dir.join("earlier_big.bin"), 3 * 1024 * 1024); // older than the run: never touched
    std::thread::sleep(std::time::Duration::from_millis(1100));
    let guard = DiskGuard::new(&dir, 100).unwrap().with_file_limit_mb(2);
    assert_eq!(guard.file_limit_mb(), Some(2));
    write(&dir.join("big.bin"), 3 * 1024 * 1024); // 3 MB: over the 2 MB file limit, far under the 100 MB budget
    write(&dir.join("ok.bin"), 1024 * 1024);
    let reclaimed = guard.reclaim().expect("the file over the limit goes");
    assert_eq!((reclaimed.files, reclaimed.bytes), (1, 3 * 1024 * 1024));
    assert!(!dir.join("big.bin").exists() && dir.join("ok.bin").exists() && dir.join("earlier_big.bin").exists());
    let _ = std::fs::remove_dir_all(&dir);
  }

  /// Windows has no `RLIMIT_FSIZE`, so its guard carries the run's file limit; Unix stops the write itself and keeps
  /// the budget alone.
  #[test]
  fn only_a_platform_without_rlimit_fsize_gets_a_per_file_limit_from_the_runs_limits() {
    let dir = crate::test_support::unique_dir("disk_for_limits");
    let limits = crate::sandbox::ResourceLimits { file_mb: 7, disk_mb: 9, ..Default::default() };
    let guard = DiskGuard::for_limits(&dir, &limits).unwrap();
    assert_eq!(guard.budget_mb(), 9);
    assert_eq!(guard.file_limit_mb(), if cfg!(windows) { Some(7) } else { None });
    assert!(DiskGuard::for_limits(&dir, &crate::sandbox::ResourceLimits { disk_mb: 0, ..limits }).is_none(), "0 is unbounded");
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn a_zero_budget_is_unbounded_and_a_missing_dir_has_no_guard() {
    assert!(DiskGuard::new(Path::new("/nonexistent/xyzzy"), 10).is_none());
    let dir = crate::test_support::unique_dir("disk_zero");
    assert!(DiskGuard::new(&dir, 0).is_none(), "a zero budget means no guard");
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn the_notice_names_the_budget_and_what_went() {
    let r = Reclaimed { bytes: 5 * 1024 * 1024, files: 2 };
    let n = r.notice(3);
    assert!(n.contains("more than 3 MB"), "{n}");
    assert!(n.contains("2 file(s)") && n.contains("5 MB"), "{n}");
  }
}
