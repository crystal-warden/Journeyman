//! Landlock LSM filesystem and network confinement — the process-self isolation layer on Linux.
//!
//! # What it guarantees
//!
//! - **Filesystem isolation**:
//!   - Read and execute access is restricted to an explicit allowlist of paths (system binaries and libraries
//!     in `/usr`, `/lib`, `/lib64`, `/bin`, `/sbin`, configuration and certificates in `/etc`, `/dev/null`,
//!     `/dev/urandom`, `/dev/zero`, the bundled toolchain root, vendored crate sources, and the workspace).
//!     Files outside this allowlist (including the user's HOME directory like `~/.ssh`, `~/.aws`, `~/.bashrc`)
//!     CANNOT be read or executed.
//!   - Write access is restricted strictly to the workspace directory.
//! - **Network isolation** (with Landlock ABI 4+, Linux 6.7+):
//!   - TCP `bind` and `connect` operations are restricted strictly to `sandbox::LOOPBACK_PORTS` (7870..=7899).
//!
//! # What it does NOT guarantee
//!
//! - **No process namespace isolation**: process isolation via PID namespaces is not available without unprivileged
//!   user namespaces. Sandboxed processes can observe other processes owned by the same user via `/proc`.
//!   `ptrace` and `process_vm_*` remain denied by seccomp-BPF (`seccomp.rs`), and Yama LSM limits tracing.
//! - **Signal isolation before ABI 6**: on kernels before Landlock ABI 6 (6.12) the sandbox can signal other
//!   processes of the same user; from ABI 6 signals and abstract unix sockets are scoped to the sandbox.
//! - **Unix sockets** are not Landlock's to govern (connecting to a socket file is not an access right), so
//!   `seccomp.rs` refuses `socket()` outright under this sandbox; `socketpair()` stays available.
//! - **Kernel ABI dependence**: if Landlock is disabled, unsupported by kernel (< 5.13), or restricted by LSM policies,
//!   the run goes through bubblewrap when it is installed and is refused when it is not (`sandbox::linux_backend`); it is
//!   never started under rlimits alone. `sandbox_status()` reports the level actually applied.

#![cfg(target_os = "linux")]

use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::path::{Path, PathBuf};

// Linux syscall numbers (x86_64, aarch64, riscv64 share 444, 445, 446)
const SYS_LANDLOCK_CREATE_RULESET: libc::c_long = 444;
const SYS_LANDLOCK_ADD_RULE: libc::c_long = 445;
const SYS_LANDLOCK_RESTRICT_SELF: libc::c_long = 446;

// Flags for landlock_create_ruleset
const LANDLOCK_CREATE_RULESET_VERSION: u32 = 1 << 0;

// Rule types for landlock_add_rule
const LANDLOCK_RULE_PATH_BENEATH: u32 = 1;
const LANDLOCK_RULE_NET_PORT: u32 = 2;

// Landlock FS Access Rights
pub const LANDLOCK_ACCESS_FS_EXECUTE: u64 = 1 << 0;
pub const LANDLOCK_ACCESS_FS_WRITE_FILE: u64 = 1 << 1;
pub const LANDLOCK_ACCESS_FS_READ_FILE: u64 = 1 << 2;
pub const LANDLOCK_ACCESS_FS_READ_DIR: u64 = 1 << 3;
pub const LANDLOCK_ACCESS_FS_REMOVE_DIR: u64 = 1 << 4;
pub const LANDLOCK_ACCESS_FS_REMOVE_FILE: u64 = 1 << 5;
pub const LANDLOCK_ACCESS_FS_MAKE_CHAR: u64 = 1 << 6;
pub const LANDLOCK_ACCESS_FS_MAKE_DIR: u64 = 1 << 7;
pub const LANDLOCK_ACCESS_FS_MAKE_REG: u64 = 1 << 8;
pub const LANDLOCK_ACCESS_FS_MAKE_SOCK: u64 = 1 << 9;
pub const LANDLOCK_ACCESS_FS_MAKE_FIFO: u64 = 1 << 10;
pub const LANDLOCK_ACCESS_FS_MAKE_BLOCK: u64 = 1 << 11;
pub const LANDLOCK_ACCESS_FS_MAKE_SYM: u64 = 1 << 12;
pub const LANDLOCK_ACCESS_FS_REFER: u64 = 1 << 13;      // ABI 2+ (5.19)
pub const LANDLOCK_ACCESS_FS_TRUNCATE: u64 = 1 << 14;   // ABI 3+ (6.2)
pub const LANDLOCK_ACCESS_FS_IOCTL_DEV: u64 = 1 << 15;  // ABI 5+ (6.10)

// Landlock scopes (ABI 6+, kernel 6.12): confine the process to its own domain for these.
pub const LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET: u64 = 1 << 0;
pub const LANDLOCK_SCOPE_SIGNAL: u64 = 1 << 1;

// Landlock Net Access Rights (ABI 4+, kernel 6.7)
pub const LANDLOCK_ACCESS_NET_BIND_TCP: u64 = 1 << 0;
pub const LANDLOCK_ACCESS_NET_CONNECT_TCP: u64 = 1 << 1;

#[repr(C)]
struct landlock_ruleset_attr {
  handled_access_fs: u64,
  handled_access_net: u64,
  scoped: u64,
}

/// The kernel's struct is packed (12 bytes); this one is 16 with 4 bytes of tail padding. The kernel copies only its
/// own 12, and both fields sit at the same offsets (0 and 8) in either layout, so the padding is never read.
#[repr(C)]
struct landlock_path_beneath_attr {
  allowed_access: u64,
  parent_fd: i32,
}

#[repr(C)]
struct landlock_net_port_attr {
  allowed_access: u64,
  port: u64,
}

/// # Safety
/// `attr` is null with `size` 0 (the version query), or points at a live `landlock_ruleset_attr` with `size` at most
/// its size. The returned fd, if not negative, is the caller's to close.
unsafe fn sys_landlock_create_ruleset(
  attr: *const landlock_ruleset_attr,
  size: usize,
  flags: u32,
) -> libc::c_int {
  libc::syscall(SYS_LANDLOCK_CREATE_RULESET, attr, size, flags) as libc::c_int
}

/// # Safety
/// `rule_attr` points at a live attribute struct of the kind `rule_type` names, for the length of the call.
unsafe fn sys_landlock_add_rule(
  ruleset_fd: libc::c_int,
  rule_type: u32,
  rule_attr: *const libc::c_void,
  flags: u32,
) -> libc::c_int {
  libc::syscall(SYS_LANDLOCK_ADD_RULE, ruleset_fd, rule_type, rule_attr, flags) as libc::c_int
}

/// # Safety
/// Integer arguments only, so nothing in memory is at risk; it is `unsafe` because it confines the calling thread for
/// good. Call it in the child between fork and exec (`apply_landlock_pre_exec`), after PR_SET_NO_NEW_PRIVS.
pub unsafe fn sys_landlock_restrict_self(ruleset_fd: libc::c_int, flags: u32) -> libc::c_int {
  libc::syscall(SYS_LANDLOCK_RESTRICT_SELF, ruleset_fd, flags) as libc::c_int
}

/// Query the supported Landlock ABI version of the running kernel.
/// Returns 0 if Landlock is unavailable or unsupported (< 5.13).
pub fn abi_version() -> i32 {
  static VERSION: std::sync::OnceLock<i32> = std::sync::OnceLock::new();
  *VERSION.get_or_init(|| {
    // SAFETY: the documented version query: a null attribute with size 0. It returns the ABI or an error, never an fd.
    let res = unsafe { sys_landlock_create_ruleset(std::ptr::null(), 0, LANDLOCK_CREATE_RULESET_VERSION) };
    if res > 0 {
      res
    } else {
      0
    }
  })
}

/// Bitmask of supported FS access rights for a given ABI version.
pub fn handled_access_fs_for_abi(abi: i32) -> u64 {
  match abi {
    0 => 0,
    1 => (1 << 13) - 1, // bits 0..=12
    2 => (1 << 14) - 1, // bits 0..=13 (includes REFER)
    3 | 4 => (1 << 15) - 1, // bits 0..=14 (includes TRUNCATE)
    _ => (1 << 16) - 1, // bits 0..=15 (includes IOCTL_DEV)
  }
}

/// Bitmask of supported Net access rights for a given ABI version.
pub fn handled_access_net_for_abi(abi: i32) -> u64 {
  if abi >= 4 {
    LANDLOCK_ACCESS_NET_BIND_TCP | LANDLOCK_ACCESS_NET_CONNECT_TCP
  } else {
    0
  }
}

fn add_path_rule(ruleset_fd: RawFd, path: &Path, allowed_access: u64) -> io::Result<()> {
  // An O_PATH handle through std (no raw open, fstat or close to get wrong), opened from the path's own bytes: the
  // earlier lossy UTF-8 conversion opened a different path for a name that is not UTF-8. A path that cannot be opened
  // gets no rule, so it stays out of reach: missing rules only ever take access away.
  use std::os::unix::fs::OpenOptionsExt;
  let Ok(handle) = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_PATH | libc::O_CLOEXEC).open(path) else {
    return Ok(());
  };
  let is_dir = handle.metadata().map(|m| m.is_dir()).unwrap_or_else(|_| path.is_dir());

  let effective_access = if is_dir {
    allowed_access
  } else {
    allowed_access & !(LANDLOCK_ACCESS_FS_READ_DIR | LANDLOCK_ACCESS_FS_REMOVE_DIR | LANDLOCK_ACCESS_FS_MAKE_DIR)
  };

  let path_attr = landlock_path_beneath_attr {
    allowed_access: effective_access,
    parent_fd: handle.as_raw_fd(),
  };
  // SAFETY: `path_attr` is a live PATH_BENEATH attribute for the whole call, and its fd stays open because `handle`
  // is dropped only after the call. The kernel takes its own reference to the file; the handle may close afterwards.
  let res = unsafe {
    sys_landlock_add_rule(
      ruleset_fd,
      LANDLOCK_RULE_PATH_BENEATH,
      &path_attr as *const _ as *const libc::c_void,
      0,
    )
  };
  if res < 0 {
    let err = io::Error::last_os_error();
    log::warn!("add_path_rule failed for {:?} (is_dir={}): {}", path, is_dir, err);
    Err(err)
  } else {
    Ok(())
  }
}

/// Read-only access beneath `path`, and beneath its canonical form when that differs (a symlinked
/// toolchain or workspace). Only the path itself: never its parents, since a toolchain or workspace inside
/// the home directory would otherwise open the whole home directory to the sandbox.
fn add_ro_path(rfd: RawFd, path: &Path, ro_access: u64) {
  if !path.exists() {
    return;
  }
  let _ = add_path_rule(rfd, path, ro_access);
  if let Ok(canon) = std::fs::canonicalize(path) {
    if canon != path {
      let _ = add_path_rule(rfd, &canon, ro_access);
    }
  }
}

/// Cargo reads `.cargo/config.toml` (or the older `.cargo/config`) in every directory above the one it
/// runs in (or above extra read-only paths such as the toolchain root), and refuses to build when one
/// exists and cannot be read. Allow exactly those files, read-only, rather than the directories that hold them:
/// the workspace usually sits under the home directory, and its `.cargo` directory also holds `credentials.toml`.
fn add_cargo_config_files(rfd: RawFd, workspace_dir: &Path, extra_ro_paths: &[PathBuf], read_file: u64) {
  let mut seen = std::collections::BTreeSet::new();
  let mut roots = vec![workspace_dir.to_path_buf()];
  if let Ok(canon) = std::fs::canonicalize(workspace_dir) {
    roots.push(canon);
  }
  for p in extra_ro_paths {
    roots.push(p.clone());
    if let Ok(canon) = std::fs::canonicalize(p) {
      roots.push(canon);
    }
  }
  if let Ok(cwd) = std::env::current_dir() {
    roots.push(cwd.clone());
    if let Ok(canon) = std::fs::canonicalize(&cwd) {
      roots.push(canon);
    }
  }
  for root in roots {
    for dir in root.ancestors() {
      for name in [".cargo/config.toml", ".cargo/config"] {
        let file = dir.join(name);
        if file.is_file() && seen.insert(file.clone()) {
          let _ = add_path_rule(rfd, &file, read_file);
        }
      }
    }
  }
}

fn add_system_ro_paths(rfd: RawFd, ro_access: u64, handled_access_fs: u64, include_proc: bool) {
  // System binaries and configuration
  for p in ["/usr", "/lib", "/lib64", "/bin", "/sbin", "/etc"] {
    let path = Path::new(p);
    if path.exists() {
      let _ = add_path_rule(rfd, path, ro_access);
      if let Ok(canon) = std::fs::canonicalize(path) {
        if canon != path {
          let _ = add_path_rule(rfd, &canon, ro_access);
        }
      }
    }
  }

  // Devices
  let dev_null_access = ro_access | ((LANDLOCK_ACCESS_FS_WRITE_FILE) & handled_access_fs);
  for p in ["/dev/null", "/dev/zero", "/dev/urandom"] {
    let path = Path::new(p);
    if path.exists() {
      let access = if p == "/dev/null" || p == "/dev/zero" { dev_null_access } else { ro_access };
      let _ = add_path_rule(rfd, path, access);
    }
  }

  // Optional /proc
  if include_proc {
    let proc_path = Path::new("/proc");
    if proc_path.exists() {
      let _ = add_path_rule(rfd, proc_path, ro_access);
    }
  }
}

fn add_net_rules(rfd: RawFd, abi: i32, handled_access_net: u64, net_ports: Option<&[u16]>) {
  if abi >= 4 && handled_access_net > 0 {
    if let Some(ports) = net_ports {
      let net_access = LANDLOCK_ACCESS_NET_BIND_TCP | LANDLOCK_ACCESS_NET_CONNECT_TCP;
      for &port in ports {
        let net_attr = landlock_net_port_attr {
          allowed_access: net_access,
          port: port as u64,
        };
        // SAFETY: `net_attr` is a live NET_PORT attribute for the whole call; the ruleset fd is open (the caller owns it).
        unsafe {
          sys_landlock_add_rule(
            rfd,
            LANDLOCK_RULE_NET_PORT,
            &net_attr as *const _ as *const libc::c_void,
            0,
          );
        }
      }
    }
  }
}

fn build_ruleset_attr(abi: i32, net_ports: Option<&[u16]>) -> (landlock_ruleset_attr, usize, u64, u64) {
  let handled_access_fs = handled_access_fs_for_abi(abi);
  let handled_access_net = if net_ports.is_some() {
    handled_access_net_for_abi(abi)
  } else {
    0
  };

  // From ABI 6 the sandbox cannot signal processes outside it, nor connect to abstract unix sockets
  // outside it, closing the two gaps a missing PID and network namespace would otherwise leave.
  #[allow(unused_mut)]
  let mut scoped = if abi >= 6 { LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET | LANDLOCK_SCOPE_SIGNAL } else { 0 };
  // Test-only: drop Landlock's own signal scope so the seccomp signal guard (the ABI-<6 fallback) can be exercised in
  // isolation on an ABI-6+ host. Never compiled into a release build.
  #[cfg(test)]
  if super::force_signal_guard() {
    scoped &= !LANDLOCK_SCOPE_SIGNAL;
  }
  let attr = landlock_ruleset_attr {
    handled_access_fs,
    handled_access_net,
    scoped,
  };
  // The struct grew a field per ABI generation; pass only the size this kernel understands.
  let attr_size = if scoped != 0 {
    std::mem::size_of::<landlock_ruleset_attr>()
  } else if handled_access_net > 0 {
    16
  } else {
    8
  };
  (attr, attr_size, handled_access_fs, handled_access_net)
}

/// Prepare a Landlock ruleset for a sandboxed execution.
///
/// Returns `Ok(Some(OwnedFd))` if Landlock is available and the ruleset was constructed successfully.
/// Returns `Ok(None)` if Landlock is not supported by the kernel.
pub fn create_ruleset(
  workspace_dir: &Path,
  extra_ro_paths: &[PathBuf],
  include_proc: bool,
  net_ports: Option<&[u16]>,
) -> io::Result<Option<OwnedFd>> {
  let abi = abi_version();
  if abi < 1 {
    return Ok(None);
  }

  let (attr, attr_size, handled_access_fs, handled_access_net) = build_ruleset_attr(abi, net_ports);

  // SAFETY: `attr` is live for the call and `attr_size` is 8, 16 or its full size (24), never more than it holds.
  let fd = unsafe { sys_landlock_create_ruleset(&attr, attr_size, 0) };
  if fd < 0 {
    return Err(io::Error::last_os_error());
  }
  // SAFETY: `fd` was just created by the kernel for us, is open, and nothing else owns it.
  let ruleset = unsafe { OwnedFd::from_raw_fd(fd) };
  let rfd = ruleset.as_raw_fd();

  // 1. Writable path: the workspace directory (raw and canonical)
  let _ = add_path_rule(rfd, workspace_dir, handled_access_fs);
  if let Ok(canon_ws) = std::fs::canonicalize(workspace_dir) {
    if canon_ws != workspace_dir {
      let _ = add_path_rule(rfd, &canon_ws, handled_access_fs);
    }
  }

  // 2. Read-Only paths:
  let ro_access = (LANDLOCK_ACCESS_FS_READ_FILE
    | LANDLOCK_ACCESS_FS_READ_DIR
    | LANDLOCK_ACCESS_FS_EXECUTE)
    & handled_access_fs;

  add_system_ro_paths(rfd, ro_access, handled_access_fs, include_proc);

  // Extra read-only paths (toolchain root, vendor sources, site-packages, sysroot)
  for p in extra_ro_paths {
    add_ro_path(rfd, p, ro_access);
  }
  add_cargo_config_files(rfd, workspace_dir, extra_ro_paths, LANDLOCK_ACCESS_FS_READ_FILE & handled_access_fs);

  // 3. Network rules (ABI 4+)
  add_net_rules(rfd, abi, handled_access_net, net_ports);

  Ok(Some(ruleset))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn landlock_abi_is_detected() {
    let abi = abi_version();
    log::info!("Detected Landlock ABI: {abi}");
    assert!(abi >= 0);
  }

  #[test]
  fn create_ruleset_returns_fd_when_supported() {
    let abi = abi_version();
    let ws = std::env::temp_dir().join(format!("jm_landlock_test_{}", std::process::id()));
    let _ = std::fs::create_dir_all(&ws);

    let res = create_ruleset(&ws, &[], false, Some(&[7878]));
    if abi >= 1 {
      assert!(res.is_ok());
      let ruleset = res.unwrap();
      assert!(ruleset.is_some());
    } else {
      assert!(res.unwrap().is_none());
    }

    let _ = std::fs::remove_dir_all(&ws);
  }

  #[test]
  fn create_ruleset_allows_extra_ro_cargo_config_files() {
    let abi = abi_version();
    let ws = std::env::temp_dir().join(format!("jm_landlock_cfg_test_{}", std::process::id()));
    let extra_ro = ws.join("extra_ro/toolchain");
    let cargo_dir = extra_ro.join(".cargo");
    std::fs::create_dir_all(&cargo_dir).unwrap();
    std::fs::write(cargo_dir.join("config.toml"), "[build]\njobs = 2\n").unwrap();

    let res = create_ruleset(&ws, &[extra_ro], false, None);
    if abi >= 1 {
      assert!(res.is_ok());
      assert!(res.unwrap().is_some());
    }
    let _ = std::fs::remove_dir_all(&ws);
  }
}
