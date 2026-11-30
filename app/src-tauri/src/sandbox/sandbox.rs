//! Sandbox isolation for user/AI-generated code execution.
//!
//! Journeyman compiles and runs code the learner (or the AI mentor) wrote. That is the app's
//! primary attack surface, so execution is confined in depth:
//!
//! 1. **Wall-clock timeout** + **POSIX rlimits** (`process.rs`) — a wall clock and CPU limit stop runaways, a
//!    per-process `RLIMIT_AS` a single allocation, `RLIMIT_FSIZE` a huge file, and a relative `RLIMIT_NPROC` a fork
//!    bomb (set to the user's current task count plus a margin). Where the host has a user systemd manager, a
//!    transient-scope cgroup (`cgroup.rs`) also caps the run's AGGREGATE memory and process count, which the
//!    per-process rlimits cannot; otherwise the run falls back to the rlimits, logged.
//! 2. **Filesystem and network confinement.** On Linux the default is **Landlock** (`landlock.rs`),
//!    applied in the child before exec: workspace-only writes, a read-only allowlist, no network.
//!    **Bubblewrap** namespaces (`bwrap.rs`: read-only root, workspace-only writes, no network) are used when
//!    `JOURNEYMAN_SANDBOX=bwrap` is set, and whenever the kernel has no Landlock and bubblewrap is installed.
//! 3. **Seccomp-BPF** (`seccomp.rs`) — denies syscalls with no role in compiling an exercise; applied
//!    under either Linux backend.
//! 4. **Output truncation** — a chatty program can't exhaust app memory.
//!
//! Layers 2 and 3 address DIFFERENT surfaces: layer 2 decides what the child can see and reach,
//! seccomp decides what it can ask the kernel to do. A filesystem-perfect sandbox still exposes the
//! whole syscall surface, and kernel bugs are reached through syscalls rather than through paths.
//!
//! On Linux layer 2 is required: with no Landlock in the kernel the run goes through bubblewrap, and with neither the
//! run is refused with the reason and the program never starts (`linux_backend`, `IsolationLevel::Unavailable`); it is
//! never run under layers 1 and 4 alone. `sandbox_status()` reports which layers are actually active, is logged once
//! at start, and lets the tests assert on it instead of assuming. Landlock has no PID namespace; the label says so.
//!
//! macOS applies an equivalent posture through `sandbox-exec` (no network, workspace-only writes) —
//! see `macos_sandbox_profile` and `SANDBOX.md`; it is `Sandboxed`, not `Filtered`, because it has no
//! read-only-root namespace or seccomp filter. The Mac App Store flavor cannot use `sandbox-exec`
//! (no nesting inside the App Sandbox) and reports `AppSandbox`, the app-wide confinement it inherits. Windows remains limits-only (see `SANDBOX.md`).

use std::path::{Path, PathBuf};

pub use super::bwrap::{bwrap_problem, build_bwrap_args, build_bwrap_args_in, find_bwrap, BUNDLED_BWRAP};
pub use super::macos::{find_sandbox_exec, macos_sandbox_profile};

/// Which isolation layers are active for a given run.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IsolationLevel {
  /// Landlock LSM (ABI version) + seccomp + rlimits + timeout (the default posture on Linux).
  Landlocked { abi: i32, seccomp: bool },
  /// bwrap namespaces + seccomp + rlimits + timeout (JOURNEYMAN_SANDBOX=bwrap, or a kernel without Landlock).
  Filtered,
  /// bwrap namespaces + rlimits + timeout, but no syscall filter for this architecture.
  Namespaced,
  /// macOS `sandbox-exec` + rlimits + timeout: no network, workspace-only writes. A DIFFERENT
  /// mechanism from bwrap (allow-default reads rather than a mount namespace, no syscall filter), so
  /// it gets its own label rather than being reported as `Namespaced` and overstating the guarantee.
  Sandboxed,
  /// macOS App Sandbox (the Mac App Store flavor) + rlimits + timeout. The confinement is the
  /// APP's, inherited by every child: a learner's program may do whatever Journeyman itself may.
  /// That is weaker than `Sandboxed` on two counts, and the label says so: writes reach the app's
  /// own container and the workspace folder the learner chose (not the workspace alone), and the
  /// app's network entitlements (client and server, for the loopback lessons) let a program reach
  /// any host, not just loopback.
  AppSandbox,
  /// Windows `wincage` (AppContainer with zero capabilities + Job Object): no network,
  /// workspace-only writes, memory/CPU/process limits, kill-on-close. A DIFFERENT mechanism again
  /// (capability SIDs + ACLs, no mount namespace, no syscall filter), so it gets its own label.
  Contained,
  /// Linux with neither Landlock nor bubblewrap: no confinement exists, so every confined run is refused (the
  /// program never starts) rather than run under rlimits alone.
  Unavailable,
  /// No OS sandbox available. On Unix: rlimits + timeout. On Windows: the wall-clock timeout ALONE
  /// (rlimits do not exist there) — degraded, and labelled as exactly that.
  LimitsOnly,
}

impl IsolationLevel {
  pub fn as_str(&self) -> String {
    match self {
      IsolationLevel::Landlocked { abi, seccomp } => {
        if *seccomp {
          format!("landlocked (Landlock ABI {abi}: workspace-only writes, ro allowlist, no network; seccomp syscall deny-list; no PID namespace)")
        } else {
          format!("landlocked (Landlock ABI {abi}: workspace-only writes, ro allowlist, no network; no PID namespace)")
        }
      }
      IsolationLevel::Filtered => {
        "filtered (bwrap: ro-root, workspace-only writes, no network; seccomp syscall deny-list)".to_string()
      }
      IsolationLevel::Namespaced => "namespaced (bwrap: ro-root, workspace-only writes, no network)".to_string(),
      IsolationLevel::Sandboxed => {
        "sandboxed (macOS sandbox-exec: no network, workspace-only writes; no syscall filter)".to_string()
      }
      IsolationLevel::AppSandbox => {
        "app-sandboxed (macOS App Sandbox inherited from Journeyman: writes only in the app's container and the workspace folder you chose; network as the app's entitlements allow, not loopback-only; no per-run profile, no syscall filter)".to_string()
      }
      IsolationLevel::Contained => {
        "contained (Windows AppContainer: no network, workspace-only writes; Job Object: memory/CPU/process limits)".to_string()
      }
      IsolationLevel::Unavailable => {
        "unavailable (no Landlock and no bubblewrap on this Linux: runs are refused, never started unconfined)".to_string()
      }
      IsolationLevel::LimitsOnly => {
        if cfg!(windows) {
          "timeout-only (no OS sandbox and no resource limits on Windows: wall-clock timeout only)".to_string()
        } else {
          "limits-only (no OS sandbox: rlimits + wall-clock timeout)".to_string()
        }
      }
    }
  }
}

/// Locate the Windows execution cage (`wincage.exe`, built from `src/bin/wincage.rs`). It lives
/// beside the app binary — cargo puts every bin of the package in one target dir, and the bundle
/// ships it as a sidecar. `None` off Windows, so callers need no `cfg`.
pub fn find_wincage() -> Option<PathBuf> {
  #[cfg(windows)]
  {
    let sibling = std::env::current_exe().ok()?.parent()?.join("wincage.exe");
    if sibling.is_file() {
      return Some(sibling);
    }
    let path = std::env::var_os("PATH")?;
    return std::env::split_paths(&path).map(|d| d.join("wincage.exe")).find(|p| p.is_file());
  }
  #[cfg(not(windows))]
  {
    None
  }
}

/// The loopback ports a learner's servers and their clients may use. On Linux the sandbox has a
/// private network namespace, so its loopback is not the host's and any port is safe. On macOS there
/// is one loopback shared with every app on the machine, so learner code may CONNECT only to this
/// range: its own servers (serve mode, gates, a scanner simulator talking to the intake service) live
/// here, and a database or model server elsewhere on the host's loopback stays unreachable.
pub const LOOPBACK_PORTS: std::ops::RangeInclusive<u16> = 7870..=7899;

/// Report the isolation level that would be applied to a run right now.
///
/// Reported rather than assumed, and reported per LAYER: an architecture with no syscall table
/// gets `Namespaced`, not `Filtered`, so "seccomp is on" is never claimed where it is not.
pub fn sandbox_status() -> IsolationLevel {
  if crate::flavor::APP_SANDBOXED {
    // The store flavor: Apple's App Sandbox is the cage, applied to the app and inherited by every
    // child. It cannot be detected as absent from inside (the app would not have launched), so it is
    // reported, not probed.
    return IsolationLevel::AppSandbox;
  }
  if cfg!(target_os = "macos") {
    return if find_sandbox_exec().is_some() {
      IsolationLevel::Sandboxed
    } else {
      IsolationLevel::LimitsOnly
    };
  }
  if cfg!(windows) {
    return if find_wincage().is_some() {
      IsolationLevel::Contained
    } else {
      IsolationLevel::LimitsOnly
    };
  }

  #[cfg(target_os = "linux")]
  let level = match linux_backend() {
    LinuxBackend::Bwrap(_) if super::seccomp::filter_program().is_some() => IsolationLevel::Filtered,
    LinuxBackend::Bwrap(_) => IsolationLevel::Namespaced,
    LinuxBackend::Landlock { abi } => IsolationLevel::Landlocked { abi, seccomp: super::seccomp::filter_program().is_some() },
    LinuxBackend::Refused(_) => IsolationLevel::Unavailable,
  };
  #[cfg(not(target_os = "linux"))]
  let level = IsolationLevel::LimitsOnly;
  level
}

/// The resource budget for one sandboxed run, enforced on Unix by rlimits plus a wall-clock timeout
/// and on Windows by the cage's Job Object.
///
/// The default is the original tight budget, right for running a learner's program. A toolchain
/// command may declare more (`toolchain::CommandLimits`) because compiling a real dependency graph
/// (tokio, serde, the book's `trpl`) cannot finish in 15 seconds on a floor-tier laptop, and the
/// declared values are clamped to [`ResourceLimits::CEILING`] so a pack can never ask for unlimited
/// resources.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResourceLimits {
  pub wall_secs: u64,
  /// Per process; inherited by every child (cargo, each rustc, the linker, the learner's program).
  pub cpu_secs: u64,
  pub address_space_mb: u64,
  pub file_mb: u64,
  /// How many processes beyond the user's current count a run may create: `RLIMIT_NPROC` is set to the user's
  /// present process count plus this, so a fork bomb is stopped without a flat low number breaking the learner's
  /// own desktop session (which is already running its processes). The cgroup `pids.max`, where one is available,
  /// is the firmer aggregate cap; this is the floor that holds everywhere.
  pub extra_procs: u64,
  /// Whether `address_space_mb` is also set as the per-process `RLIMIT_AS`. Always true except in host mode, where a
  /// GPU driver's virtual reservations would be refused; the run's aggregate memory is still capped by its cgroup.
  pub address_rlimit: bool,
  /// The most a single run may leave in the workspace, in MiB, across ALL the files it writes — the aggregate the
  /// per-file `RLIMIT_FSIZE` cannot bound. Enforced after the run by `disk::DiskGuard`, which removes the run's own
  /// over-budget files and tells the learner. 0 means unbounded. A real build declares a higher value
  /// (`toolchain::CommandLimits`), clamped to [`ResourceLimits::CEILING`].
  pub disk_mb: u64,
}

impl ResourceLimits {
  /// The default process margin for a learner's program. What the lessons need is small: the Python pack's heaviest
  /// finished workspace (the floor's threads, a server beside its client, the SQL store, the debugger) adds at most 18
  /// tasks to the whole `verify:python` gate, and the gate passes with a margin of 40. The rest is room for the user's
  /// OTHER activity during a run, because `RLIMIT_NPROC` counts every task of the user, not the run's: with 128 a full
  /// parallel test run on a busy machine had `fork` refused (EAGAIN) in an innocent run, so 256 is the smallest
  /// round figure that held. A fork bomb is stopped at 256 more tasks (512 reached 495 processes and 6.9 GB resident
  /// on a 20-core machine).
  pub const DEFAULT_PROC_MARGIN: u64 = 256;
  /// The margin for a compiler's own commands (`cargo`, a rustc per crate, each with its codegen threads, the linker):
  /// `Toolchain::proc_margin`.
  pub const COMPILER_PROC_MARGIN: u64 = 512;
}

impl Default for ResourceLimits {
  fn default() -> Self {
    // disk_mb 512: ample for a learner program's output (ten-plus files at the 50 MB per-file cap), low enough that
    // the measured 2 GB disk flood is caught and reclaimed. A build raises it through `toolchain::CommandLimits`.
    Self { wall_secs: 15, cpu_secs: 10, address_space_mb: 1024, file_mb: 50, extra_procs: Self::DEFAULT_PROC_MARGIN, address_rlimit: true, disk_mb: 512 }
  }
}

impl ResourceLimits {
  /// The most any pack may ask for. Generous enough for a cold build of a service's dependency graph
  /// on a slow machine, bounded so a declared budget is still a budget.
  pub const CEILING: ResourceLimits =
    ResourceLimits { wall_secs: 900, cpu_secs: 600, address_space_mb: 8192, file_mb: 1024, extra_procs: 4096, address_rlimit: true, disk_mb: 8192 };
}

/// Runs in the forked child (from `apply_landlock_pre_exec`): stack values and system calls only.
#[cfg(target_os = "linux")]
fn apply_landlock_rlimits(limits: &ResourceLimits) {
  if limits.address_space_mb > 0 && limits.address_rlimit {
    let as_bytes = limits.address_space_mb * 1024 * 1024;
    let rlim = libc::rlimit { rlim_cur: as_bytes as libc::rlim_t, rlim_max: as_bytes as libc::rlim_t };
    // SAFETY: setrlimit reads one stack struct that outlives the call; it is a plain system call, safe after fork.
    unsafe { libc::setrlimit(libc::RLIMIT_AS, &rlim); }
  }
  if limits.cpu_secs > 0 {
    let rlim = libc::rlimit { rlim_cur: limits.cpu_secs as libc::rlim_t, rlim_max: limits.cpu_secs as libc::rlim_t };
    // SAFETY: as above.
    unsafe { libc::setrlimit(libc::RLIMIT_CPU, &rlim); }
  }
  if limits.file_mb > 0 {
    let fsize_bytes = limits.file_mb * 1024 * 1024;
    let rlim = libc::rlimit { rlim_cur: fsize_bytes as libc::rlim_t, rlim_max: fsize_bytes as libc::rlim_t };
    // SAFETY: as above.
    unsafe { libc::setrlimit(libc::RLIMIT_FSIZE, &rlim); }
  }
}

/// Confine the forked child before it execs the learner's program: no new privileges, the Landlock ruleset, the
/// limits, the syscall filter.
///
/// # Safety
/// Call only from a `pre_exec` closure, in the child between fork and exec, with `ruleset_fd` an open Landlock ruleset
/// (or negative) and `seccomp_prog` a whole number of 8-byte `sock_filter` instructions that stays alive for the call.
/// Nothing here allocates or takes a lock: after fork in a multi-threaded process another thread may have held the
/// allocator's lock, and the child would deadlock on it.
#[cfg(target_os = "linux")]
unsafe fn apply_landlock_pre_exec(
  ruleset_fd: i32,
  limits: ResourceLimits,
  seccomp_prog: Option<&[u8]>,
  supervisor_fd: Option<i32>,
) -> Result<(), std::io::Error> {
  // 1. PR_SET_NO_NEW_PRIVS
  // SAFETY: prctl with integer arguments only; it changes this (child) process's flags and nothing in memory.
  if libc::prctl(libc::PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) < 0 {
    return Err(std::io::Error::last_os_error());
  }

  // 2. Landlock restrict self. This path is only taken when the kernel has Landlock, so a missing
  // ruleset means building it failed: refuse to run rather than run unconfined while
  // `sandbox_status()` reports Landlock. A raw OS error, not `Error::other` with a message: that allocates, which is
  // not allowed here, and std hands only an error code back to the parent anyway.
  if ruleset_fd < 0 {
    return Err(std::io::Error::from_raw_os_error(libc::EPERM));
  }
  // SAFETY: the ruleset fd is open (the closure keeps its OwnedFd alive) and the call is a plain system call.
  if super::landlock::sys_landlock_restrict_self(ruleset_fd, 0) < 0 {
    return Err(std::io::Error::last_os_error());
  }

  // 3. rlimits
  apply_landlock_rlimits(&limits);

  // 4. Install seccomp filter. One that routes calls to the supervisor is installed with a listener, handed to the
  // supervisor thread in the app before exec; without a supervisor to hand it to, the run is refused (`Some(-1)`).
  if let (Some(prog), Some(sock)) = (seccomp_prog, supervisor_fd) {
    if sock < 0 {
      return Err(std::io::Error::from_raw_os_error(libc::EPERM));
    }
    super::supervise::install_and_hand_over(prog, sock)?;
  } else if let Some(prog) = seccomp_prog {
    let fprog = libc::sock_fprog {
      len: (prog.len() / 8) as u16,
      filter: prog.as_ptr() as *mut _,
    };
    // SAFETY: `fprog` points at the program's bytes, which the caller keeps alive for the call; the kernel copies the
    // filter before prctl returns and never writes through the pointer (the `*mut` is only the C type). The program is
    // built from whole 8-byte instructions and is far below the kernel's 4,096-instruction limit, so `len` is exact.
    if libc::prctl(libc::PR_SET_SECCOMP, libc::SECCOMP_MODE_FILTER, &fprog as *const _) < 0 {
      return Err(std::io::Error::last_os_error());
    }
  }

  Ok(())
}

/// The signal targets a run must never reach, known when its filter is built: this app process, the app's whole
/// process group (as a negative pgid, the form `kill` takes for a group), the app's parent, the reaper, and every
/// helper process the app runs (`app_helper_pids`: WebKit's web and network processes, the mentor sidecar). The run's
/// OWN process group is a different pgid (`process_group(0)` gives it the child's pid), so this never blocks a run
/// signalling itself, its own group or the children it started. Below Landlock ABI 6 the supervisor (`supervise.rs`)
/// already refuses every target outside the run; this list is refused by the filter itself, before the supervisor, so
/// the processes whose loss ends the app (a learner's SIGTERM to the web process left a window that never answered
/// again, measured on a 6.8 kernel) are protected even by the filter alone.
#[cfg(target_os = "linux")]
fn signal_protected_targets() -> Vec<i32> {
  let mut v = Vec::new();
  let app = std::process::id() as i32;
  if app > 1 {
    v.push(app);
  }
  // SAFETY: getpgrp and getppid read nothing of ours; they return this process's group id and parent pid.
  let pgrp = unsafe { libc::getpgrp() };
  if pgrp > 1 {
    v.push(-pgrp);
  }
  // SAFETY: as above.
  let parent = unsafe { libc::getppid() };
  if parent > 1 {
    v.push(parent);
  }
  if let Some(reaper) = super::lifetime::reaper_pid() {
    if reaper > 1 && !v.contains(&reaper) {
      v.push(reaper);
    }
  }
  for pid in app_helper_pids(app) {
    if !v.contains(&pid) {
      v.push(pid);
    }
  }
  v.truncate(MAX_PROTECTED);
  v
}

/// The filter repeats the protected list once per signal call, and a BPF jump spans at most 255 instructions.
#[cfg(target_os = "linux")]
const MAX_PROTECTED: usize = 96;

/// The app's helper processes: its descendants that are not learner runs (a run carries `JOURNEYMAN_RUN=<token>`, and
/// its subtree is its own). Read from each thread's `/proc/<pid>/task/<tid>/children`, since a child belongs to the
/// thread that started it; WebKit's processes may sit under its own bubblewrap, so the walk descends. A process whose
/// environment cannot be read (the reaper, which makes itself undumpable) counts as a helper.
#[cfg(target_os = "linux")]
pub(crate) fn app_helper_pids(app: i32) -> Vec<i32> {
  let marker = format!("{}={}\0", super::lifetime::RUN_TOKEN_ENV, super::lifetime::instance_token()).into_bytes();
  let children_of = |pid: i32| -> Vec<i32> {
    let mut out = Vec::new();
    let Ok(tasks) = std::fs::read_dir(format!("/proc/{pid}/task")) else { return out };
    for t in tasks.flatten() {
      if let Ok(list) = std::fs::read_to_string(t.path().join("children")) {
        out.extend(list.split_whitespace().filter_map(|c| c.parse::<i32>().ok()));
      }
    }
    out
  };
  let is_run = |pid: i32| -> bool {
    std::fs::read(format!("/proc/{pid}/environ")).map(|env| env.windows(marker.len()).any(|w| w == marker)).unwrap_or(false)
  };
  let mut found = Vec::new();
  let mut stack = children_of(app);
  while let Some(pid) = stack.pop() {
    if pid <= 1 || found.contains(&pid) || found.len() >= MAX_PROTECTED || is_run(pid) {
      continue;
    }
    found.push(pid);
    stack.extend(children_of(pid));
  }
  found
}

#[cfg(target_os = "linux")]
#[allow(clippy::too_many_arguments)] // internal Landlock wrapper passes each confinement parameter explicitly
fn wrap_with_landlock(
  program: &Path,
  program_args: &[String],
  workspace_dir: &Path,
  envs: &[(String, String)],
  extra_ro_paths: &[PathBuf],
  limits: &ResourceLimits,
  allow_ip_stream_sockets: bool,
  work_dir: Option<&Path>,
) -> std::process::Command {
  use std::os::fd::AsRawFd;
  use std::os::unix::process::CommandExt;

  let chdir_path = work_dir.unwrap_or(workspace_dir);
  let mut cmd = std::process::Command::new(program);
  cmd.args(program_args).current_dir(chdir_path);
  apply_command_env(&mut cmd, envs);

  // The caller's `TMPDIR` (the toolchain runner points it at the app's hidden folder) stands. Without one the scratch
  // folder is that same hidden folder: it was `target/` in the workspace root, which appeared in the learner's file
  // tree on every run (2026-11-09), and `plumbing_dir` never follows a link a program left there.
  if !envs.iter().any(|(k, _)| k == "TMPDIR") {
    let tmp_dir = crate::workspace::plumbing_dir(workspace_dir, ".journeyman/tmp")
      .unwrap_or_else(|_| workspace_dir.join(".journeyman").join("tmp"));
    cmd.env("TMPDIR", tmp_dir.to_string_lossy().to_string());
  }

  // IP sockets only where Landlock can confine them to the learner's loopback ports (ABI 4, Linux 6.7):
  // on an older kernel the ruleset could not restrict TCP at all, so the run gets no sockets instead.
  let allow_ip_stream_sockets = allow_ip_stream_sockets && super::landlock::abi_version() >= 4;
  let net_ports: Vec<u16> = LOOPBACK_PORTS.collect();
  let ruleset = super::landlock::create_ruleset(
    workspace_dir,
    extra_ro_paths,
    false,
    if allow_ip_stream_sockets { Some(&net_ports) } else { None },
  ).ok().flatten();

  // Without a network namespace, `socket()` is refused outright for an ordinary run: a unix socket could
  // reach the host's own sockets (the session D-Bus can start processes outside the sandbox) and an IP
  // socket the network. Serve needs TCP, which Landlock then confines to the loopback ports.
  let policy = if allow_ip_stream_sockets {
    super::seccomp::SocketPolicy::IpStreamOnly
  } else {
    super::seccomp::SocketPolicy::NoSockets
  };
  // What the filter hands to the supervisor (`supervise.rs`) in the app instead of deciding itself:
  // - signals, below Landlock ABI 6 (kernel 6.12; most machines at launch, the 22.04 and 24.04 kernels): from ABI 6
  //   the ruleset scopes signals to the sandbox itself. The supervisor lets a signal reach only the run's own
  //   processes; the filter refuses pid -1 and the app, its group and the reaper outright (the reaper is started here
  //   first so its pid is known).
  // - path-based chmod, always: the supervisor changes a mode only inside the workspace.
  // - bind and listen in serve mode: the supervisor binds loopback only.
  // chmod and bind need the app to read the run's memory; a host that forbids that (Yama ptrace_scope >= 2) keeps the
  // earlier behaviour for those two, logged once, rather than refusing every copy and every server.
  let guard_signals = super::landlock::abi_version() < 6 || super::force_signal_guard();
  let memory = super::supervise::memory_access_available();
  let supervised = super::seccomp::Supervised {
    signals: guard_signals,
    chmod: memory,
    network: memory && policy == super::seccomp::SocketPolicy::IpStreamOnly,
  };
  let protected = if guard_signals {
    let _ = super::lifetime::app_end();
    signal_protected_targets()
  } else {
    Vec::new()
  };
  let seccomp_prog = super::seccomp::filter_program_with(policy, supervised, &protected);
  // The supervisor thread for this command, and the end of its socket the child hands the listener over on. If it
  // cannot be started the child refuses to run (`Some(-1)`): a routed call with no one to answer would only fail.
  let supervisor = if supervised.any() && seccomp_prog.is_some() {
    let policy = super::supervise::Policy { signals: supervised.signals, chmod: supervised.chmod, network: supervised.network };
    match super::supervise::prepare(workspace_dir, policy) {
      Ok(p) => Some(p),
      Err(e) => {
        log::warn!("Refusing a learner run: its syscall supervisor could not be started ({e}).");
        None
      }
    }
  } else {
    None
  };
  let supervisor_fd = if supervised.any() && seccomp_prog.is_some() {
    Some(supervisor.as_ref().map(|p| p.child_fd()).unwrap_or(-1))
  } else {
    None
  };
  let ruleset_fd = ruleset.as_ref().map(|r| r.as_raw_fd()).unwrap_or(-1);
  let limits_copy = *limits;

  // SAFETY: the closure runs in the child between fork and exec. It borrows what it moved in (the filter bytes, the
  // ruleset, whose OwnedFd keeps `ruleset_fd` open, and the supervisor's socket end, which keeps `supervisor_fd` open),
  // and allocates nothing: it used to clone the filter here, a heap allocation after fork, which can deadlock the
  // child if another thread held the allocator's lock.
  unsafe {
    cmd.pre_exec(move || {
      let res = apply_landlock_pre_exec(ruleset_fd, limits_copy, seccomp_prog.as_deref(), supervisor_fd);
      let _keep_ruleset = &ruleset;
      let _keep_supervisor = &supervisor;
      res
    });
  }

  cmd
}

/// Wrap a prepared command so it executes inside the sandbox.
pub fn wrap_with_bwrap(
  program: &Path,
  program_args: &[String],
  workspace_dir: &Path,
  envs: &[(String, String)],
  extra_ro_paths: &[PathBuf],
  limits: &ResourceLimits,
) -> std::process::Command {
  wrap_sandboxed_command_in(program, program_args, workspace_dir, envs, extra_ro_paths, limits, false, None)
}

pub fn wrap_with_bwrap_in(
  program: &Path,
  program_args: &[String],
  workspace_dir: &Path,
  envs: &[(String, String)],
  extra_ro_paths: &[PathBuf],
  limits: &ResourceLimits,
  work_dir: Option<&Path>,
) -> std::process::Command {
  wrap_sandboxed_command_in(program, program_args, workspace_dir, envs, extra_ro_paths, limits, false, work_dir)
}

/// Wrap a prepared command with explicit options, including net IP stream permissions for serve mode.
pub fn wrap_sandboxed_command(
  program: &Path,
  program_args: &[String],
  workspace_dir: &Path,
  envs: &[(String, String)],
  extra_ro_paths: &[PathBuf],
  limits: &ResourceLimits,
  allow_ip_stream_sockets: bool,
) -> std::process::Command {
  wrap_sandboxed_command_in(program, program_args, workspace_dir, envs, extra_ro_paths, limits, allow_ip_stream_sockets, None)
}

/// Give a sandboxed command exactly the environment its caller declared, on top of the few host variables
/// [`host_env_passed`] names. A `CARGO_TARGET_DIR` inherited from whoever launched the app (a developer's shell, a CI
/// job) would send the learner's build output outside the workspace, where the sandbox refuses to write; it is not on
/// the list, so only a caller that sets it on purpose has it.
fn apply_command_env(cmd: &mut std::process::Command, envs: &[(String, String)]) {
  scrub_host_env(cmd);
  for (k, v) in envs {
    cmd.env(k, v);
  }
}

/// Whether a variable of the app's own environment reaches a sandboxed run. The run used to inherit all of it: every
/// token, key and socket address in the environment the app was started from (a developer's `GITHUB_TOKEN`, a CI
/// job's cloud credentials, `SSH_AUTH_SOCK`, `DBUS_SESSION_BUS_ADDRESS`) was readable by the learner's program, and a
/// tool built on this sandbox to run untrusted code would hand them to it. Only names that locate the user's own
/// toolchain or describe the locale and terminal pass (`PATH` too, which every runner replaces with the toolchain's own);
/// everything a run needs beyond them (`TMPDIR`, the pack's `run.env`) is set by the caller. Windows also keeps the system variables a process cannot start without (Winsock
/// and the C runtime need `SystemRoot`) and the profile folders the cage itself reads; Windows compares names without
/// regard to case.
pub(crate) fn host_env_passed(name: &str) -> bool {
  const COMMON: &[&str] = &[
    "PATH", "HOME", "USER", "LOGNAME", "LANG", "LANGUAGE", "TERM", "TZ", "CARGO_HOME", "RUSTUP_HOME", "RUSTUP_TOOLCHAIN",
  ];
  #[cfg(target_os = "macos")]
  const PLATFORM: &[&str] = &["__CF_USER_TEXT_ENCODING", "DEVELOPER_DIR", "SDKROOT", "MACOSX_DEPLOYMENT_TARGET"];
  #[cfg(windows)]
  const PLATFORM: &[&str] = &[
    "SystemRoot", "windir", "ComSpec", "PATHEXT", "SystemDrive", "OS", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE",
    "PROCESSOR_IDENTIFIER", "PROCESSOR_LEVEL", "PROCESSOR_REVISION", "USERPROFILE", "USERNAME", "USERDOMAIN",
    "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "ProgramData", "ProgramFiles", "ProgramFiles(x86)",
    "ProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)", "CommonProgramW6432", "PUBLIC", "ALLUSERSPROFILE",
    "COMPUTERNAME", "DriverData", "TEMP", "TMP",
  ];
  #[cfg(not(any(target_os = "macos", windows)))]
  const PLATFORM: &[&str] = &[];
  let same = |a: &str, b: &str| if cfg!(windows) { a.eq_ignore_ascii_case(b) } else { a == b };
  name.starts_with("LC_") || COMMON.iter().chain(PLATFORM).any(|n| same(n, name))
}

/// Start a sandboxed command's environment from [`host_env_passed`] alone instead of the app's whole environment.
pub(crate) fn scrub_host_env(cmd: &mut std::process::Command) {
  cmd.env_clear();
  for (k, v) in std::env::vars_os() {
    if k.to_str().is_some_and(host_env_passed) {
      cmd.env(k, v);
    }
  }
}

/// Mark every descriptor above the standard streams close-on-exec in the child, so the learner's program starts with
/// stdin, stdout and stderr and nothing else (except `keep`, a descriptor the wrapper itself is handed, such as
/// bubblewrap's seccomp filter). Rust opens its own files close-on-exec, but a C library in the app (WebKit, GLib, a
/// GPU driver) may not, and every descriptor the app held without the flag was open in the run: a file, a socket to
/// the display server or the session bus, a pipe to a helper (measured: a descriptor the test opened without
/// `O_CLOEXEC` was readable from inside the sandbox). Marking, not closing, so the descriptors the other `pre_exec`
/// steps still use (the cgroup hold pipe, the reaper socket) work until the exec closes them.
#[cfg(unix)]
pub(crate) fn close_inherited_fds_on_exec(cmd: &mut std::process::Command, keep: Option<i32>) {
  use std::os::unix::process::CommandExt;
  // SAFETY: runs in the child between fork and exec. Integer system calls only (close_range, getrlimit, fcntl) on a
  // stack struct; nothing is allocated or locked.
  unsafe {
    cmd.pre_exec(move || {
      mark_cloexec_from(3, keep);
      Ok(())
    });
  }
}

/// # Safety
/// Call only in a forked child before exec (see `close_inherited_fds_on_exec`).
#[cfg(unix)]
unsafe fn mark_cloexec_from(first: i32, keep: Option<i32>) {
  #[cfg(target_os = "linux")]
  {
    const SYS_CLOSE_RANGE: libc::c_long = 436;
    const CLOSE_RANGE_CLOEXEC: libc::c_uint = 1 << 2;
    let ranges: [(u32, u32); 2] = match keep {
      Some(k) if k >= first => [(first as u32, (k - 1) as u32), ((k + 1) as u32, u32::MAX)],
      _ => [(first as u32, u32::MAX), (1, 0)],
    };
    let mut ok = true;
    for (lo, hi) in ranges {
      if lo <= hi && libc::syscall(SYS_CLOSE_RANGE, lo as libc::c_uint, hi as libc::c_uint, CLOSE_RANGE_CLOEXEC) != 0 {
        ok = false;
      }
    }
    if ok {
      return;
    }
  }
  // No close_range (macOS, or Linux before 5.11): every descriptor below the open-files limit, one call each.
  let mut rl: libc::rlimit = std::mem::zeroed();
  let top = if libc::getrlimit(libc::RLIMIT_NOFILE, &mut rl) == 0 { (rl.rlim_cur as u64).min(1 << 16) as i32 } else { 1 << 16 };
  for fd in first..top {
    if Some(fd) != keep {
      let flags = libc::fcntl(fd, libc::F_GETFD);
      if flags >= 0 && flags & libc::FD_CLOEXEC == 0 {
        libc::fcntl(fd, libc::F_SETFD, flags | libc::FD_CLOEXEC);
      }
    }
  }
}

#[cfg(target_os = "linux")]
fn wrap_with_bwrap_cmd(
  program: &Path,
  program_args: &[String],
  workspace_dir: &Path,
  envs: &[(String, String)],
  extra_ro_paths: &[PathBuf],
  bwrap: &Path,
  work_dir: Option<&Path>,
) -> std::process::Command {
  let mut cmd = std::process::Command::new(bwrap);
  // bubblewrap hands its own environment to the program, so it starts from the same short list.
  scrub_host_env(&mut cmd);
  cmd.args(build_bwrap_args_in(workspace_dir, extra_ro_paths, work_dir));

  for (k, v) in envs {
    cmd.arg("--setenv").arg(k).arg(v);
  }

  // The syscall filter, handed to bwrap on a fd so IT installs it on the child after its own
  // privileged setup. Installing it on this process would block the mount/unshare calls the
  // sandbox is built from. The network namespace isolates the network here, so the filter keeps no
  // socket rule (the serve bridge needs a unix socket inside the namespace).
  if let Ok(Some(fd)) = super::seccomp::filter_memfd_for(super::seccomp::SocketPolicy::Unrestricted) {
    use std::os::fd::AsRawFd;
    use std::os::unix::process::CommandExt;
    let raw = fd.as_raw_fd();
    // SAFETY: runs in the child between fork and exec; dup2 is async-signal-safe and the closure allocates nothing.
    // The moved-in OwnedFd keeps `raw` open until the command is dropped, so dup2 never sees a closed or reused fd.
    // SECCOMP_FD is a fixed number above the standard streams, so the copy cannot replace stdin, stdout or stderr.
    unsafe {
      cmd.pre_exec(move || {
        if libc::dup2(raw, super::seccomp::SECCOMP_FD) < 0 {
          return Err(std::io::Error::last_os_error());
        }
        let _keep_open = &fd;
        Ok(())
      });
    }
    cmd.arg("--seccomp").arg(super::seccomp::SECCOMP_FD.to_string());
  }

  cmd.arg(program);
  cmd.args(program_args);
  cmd
}

// Windows: the cage is an exec wrapper shaped like bwrap — AppContainer (no network,
// workspace-only writes) + Job Object (limits). If the cage cannot be established, wincage
// exits 121 and never runs the program uncaged: a required condition is refused, not degraded.
#[cfg(not(target_os = "linux"))]
fn try_wrap_wincage(
  program: &Path,
  program_args: &[String],
  workspace_dir: &Path,
  envs: &[(String, String)],
  extra_ro_paths: &[PathBuf],
  limits: &ResourceLimits,
  chdir_path: &Path,
) -> Option<std::process::Command> {
  let cage = find_wincage()?;
  let mut cmd = std::process::Command::new(cage);
  cmd.arg("--workspace").arg(workspace_dir);
  // Limits parity with `apply_unix_rlimits` (lib.rs): the same address space and CPU budget,
  // passed explicitly so both platforms enforce the same numbers instead of the cage's own
  // defaults. RLIMIT_FSIZE has no Job Object equivalent and is NOT claimed on Windows;
  // 64 processes is ample for cargo + rustc + a linker.
  cmd.arg("--mem-mb").arg(limits.address_space_mb.to_string());
  cmd.arg("--cpu-secs").arg(limits.cpu_secs.to_string());
  cmd.args(["--procs", "64"]);
  // The app's pid, so the cage ends the run when the app ends however it ends, not only when the wall clock kills the
  // cage. Defense in depth with the app's kill-on-close job, which the app also puts the cage in after spawn.
  cmd.arg("--parent").arg(std::process::id().to_string());
  for p in extra_ro_paths {
    cmd.arg("--allow").arg(p);
  }
  cmd.arg("--").arg(program).args(program_args).current_dir(chdir_path);
  // The cage starts the program with its own environment (CreateProcessW is given none), so this is the program's too.
  apply_command_env(&mut cmd, envs);
  Some(cmd)
}

// macOS: bwrap is Linux-only, but `sandbox-exec` gives the two guarantees that matter —
// no network and workspace-only writes — wrapped around the same command. The read-only-root
// + seccomp layers have no macOS equivalent here; `sandbox_status()` reports `Sandboxed`, not
// `Namespaced`, so the difference is never hidden. `extra_ro_paths` is unused on this path
// (sandbox-exec allows reads by default; there is no mount namespace to bind into).
#[cfg(not(target_os = "linux"))]
fn try_wrap_macos_sandbox(
  program: &Path,
  program_args: &[String],
  workspace_dir: &Path,
  envs: &[(String, String)],
  chdir_path: &Path,
) -> Option<std::process::Command> {
  let se = find_sandbox_exec()?;
  let mut cmd = std::process::Command::new(se);
  let mut profile = macos_sandbox_profile(workspace_dir);
  if !super::macos::is_rust_tool(program) {
    profile.push_str(&super::macos::deny_rust_tools_rule());
  }
  cmd.arg("-p").arg(profile);
  cmd.arg(program).args(program_args).current_dir(chdir_path);
  apply_command_env(&mut cmd, envs);
  Some(cmd)
}

/// The one entry point every sandboxed command goes through: the confinement for this OS (below), then the
/// accounting that ends the run with the app however the app ends (`lifetime::account_for`).
#[allow(clippy::too_many_arguments)] // public sandbox entry point kept flat to preserve existing callers
pub fn wrap_sandboxed_command_in(
  program: &Path,
  program_args: &[String],
  workspace_dir: &Path,
  envs: &[(String, String)],
  extra_ro_paths: &[PathBuf],
  limits: &ResourceLimits,
  allow_ip_stream_sockets: bool,
  work_dir: Option<&Path>,
) -> std::process::Command {
  let (cmd, bwrap) = confine(program, program_args, workspace_dir, envs, extra_ro_paths, limits, allow_ip_stream_sockets, work_dir);
  finish_wrapped(cmd, bwrap)
}

/// HOST MODE: the one command constructor that applies no confinement (no Landlock, seccomp, supervisor, bubblewrap,
/// AppContainer or `sandbox-exec`), for a pack whose manifest declares `sandbox.mode = "host"` (see
/// `toolchain::attest_sandbox_mode`; the runner is the only caller). What it keeps: the workspace as the working
/// directory, exactly the environment the caller declared on top of [`host_env_passed`], the run's accounting (its own
/// process group, the reaper, the run token) and closing of inherited descriptors. The caller's runner still applies
/// the wall clock, the cpu and file rlimits, the cgroup memory and process caps, Stop, and the output cap.
pub fn wrap_host_mode_command_in(
  program: &Path,
  program_args: &[String],
  workspace_dir: &Path,
  envs: &[(String, String)],
  work_dir: Option<&Path>,
) -> std::process::Command {
  let mut cmd = std::process::Command::new(program);
  cmd.args(program_args).current_dir(work_dir.unwrap_or(workspace_dir));
  apply_command_env(&mut cmd, envs);
  finish_wrapped(cmd, false)
}

/// What every run gets whatever its confinement: the accounting that ends it with the app, no inherited descriptors,
/// and the environment and window settings that hold on every platform.
fn finish_wrapped(mut cmd: std::process::Command, bwrap: bool) -> std::process::Command {
  super::lifetime::account_for(&mut cmd);
  // Nothing the app holds open reaches the run but its standard streams (and bubblewrap's filter descriptor).
  #[cfg(unix)]
  {
    #[cfg(target_os = "linux")]
    let keep = bwrap.then_some(super::seccomp::SECCOMP_FD);
    #[cfg(not(target_os = "linux"))]
    let keep = {
      let _ = bwrap;
      None
    };
    close_inherited_fds_on_exec(&mut cmd, keep);
  }
  #[cfg(not(unix))]
  let _ = bwrap;
  // CPython 3.14 and later let one Python process run code in another by its pid (PEP 768, `sys.remote_exec`). The sandbox
  // already refuses what that needs on Linux (ptrace, process_vm_writev); this turns the interface off in every run on
  // every platform, whatever the pack declares, so no run can be made a target of another.
  cmd.env("PYTHON_DISABLE_REMOTE_DEBUG", "1");
  // The app is a GUI process, so a console program it starts (the cage, or the program itself) would otherwise open a
  // console window of its own for the length of the run. Output is piped back to the app, so the window shows nothing.
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    cmd.creation_flags(super::process::CREATE_NO_WINDOW);
  }
  cmd
}

/// Whether bubblewrap was asked for (`JOURNEYMAN_SANDBOX=bwrap`) on a kernel that has Landlock.
#[cfg(target_os = "linux")]
fn bwrap_selected() -> bool {
  std::env::var("JOURNEYMAN_SANDBOX").map(|v| v == "bwrap").unwrap_or(false)
}

/// Confine one run for this OS, and say whether bubblewrap is the confinement (its filter descriptor must survive the
/// closing of inherited descriptors).
#[allow(clippy::too_many_arguments)] // internal platform dispatch mirrors wrap_sandboxed_command_in
fn confine(
  program: &Path,
  program_args: &[String],
  workspace_dir: &Path,
  envs: &[(String, String)],
  extra_ro_paths: &[PathBuf],
  limits: &ResourceLimits,
  allow_ip_stream_sockets: bool,
  work_dir: Option<&Path>,
) -> (std::process::Command, bool) {
  #[cfg(target_os = "linux")]
  let confined = match linux_backend() {
    LinuxBackend::Bwrap(bwrap) => {
      (wrap_with_bwrap_cmd(program, program_args, workspace_dir, envs, extra_ro_paths, &bwrap, work_dir), true)
    }
    LinuxBackend::Landlock { .. } => (
      wrap_with_landlock(program, program_args, workspace_dir, envs, extra_ro_paths, limits, allow_ip_stream_sockets, work_dir),
      false,
    ),
    LinuxBackend::Refused(message) => (refused_command(program, message), false),
  };

  #[cfg(not(target_os = "linux"))]
  let confined = {
    let _ = allow_ip_stream_sockets;
    let chdir_path = work_dir.unwrap_or(workspace_dir);
    if let Some(cmd) = try_wrap_wincage(program, program_args, workspace_dir, envs, extra_ro_paths, limits, chdir_path) {
      (cmd, false)
    } else if let Some(cmd) = try_wrap_macos_sandbox(program, program_args, workspace_dir, envs, chdir_path) {
      (cmd, false)
    } else {
      // Limits-only fallback (Windows without its cage, or a macOS without sandbox-exec). The caller applies the
      // rlimits. Linux never reaches this: a Linux run is confined or refused (`linux_backend`).
      let mut cmd = std::process::Command::new(program);
      cmd.args(program_args).current_dir(chdir_path);
      apply_command_env(&mut cmd, envs);
      (cmd, false)
    }
  };
  confined
}

/// The confinement a Linux run gets. Landlock is the default; bubblewrap is used when it is asked for
/// (`JOURNEYMAN_SANDBOX=bwrap`) and found, and also whenever the kernel has no Landlock and bubblewrap is installed. With
/// neither, the run is refused: Linux never falls back to rlimits alone.
#[cfg(target_os = "linux")]
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinuxBackend {
  Landlock { abi: i32 },
  Bwrap(PathBuf),
  /// No confinement exists on this host. The text is the learner-facing reason and what to do about it.
  Refused(String),
}

/// The choice behind [`linux_backend`], from what the host offers: whether bubblewrap was asked for, the kernel's
/// Landlock ABI (0 when it has none), and where bubblewrap is, if anywhere.
#[cfg(target_os = "linux")]
pub fn choose_linux_backend(force_bwrap: bool, abi: i32, bwrap: Option<PathBuf>) -> LinuxBackend {
  match bwrap {
    Some(path) if force_bwrap || abi < 1 => LinuxBackend::Bwrap(path),
    _ if abi >= 1 => LinuxBackend::Landlock { abi },
    _ => LinuxBackend::Refused(
      "Journeyman will not run this program, because this computer offers no way to confine it. \
       The Linux kernel has no Landlock (Linux 5.13 or later with Landlock enabled), and bubblewrap (bwrap) is not installed. \
       Install bubblewrap (on Debian or Ubuntu, sudo apt install bubblewrap) or enable Landlock, then run it again."
        .to_string(),
    ),
  }
}

/// The confinement a Linux run gets on this host right now (see [`LinuxBackend`]).
#[cfg(target_os = "linux")]
pub fn linux_backend() -> LinuxBackend {
  let force = bwrap_selected();
  let (abi, bwrap) = linux_probe(force);
  choose_linux_backend(force, abi, bwrap)
}

/// A command that never starts `program`: the forked child writes the refusal to its standard error and exits 126
/// (cannot execute) before any exec, so every caller shows the reason where it shows a run's errors. Nothing is
/// allocated in the child; the message is made here, before the fork.
#[cfg(target_os = "linux")]
fn refused_command(program: &Path, message: String) -> std::process::Command {
  use std::os::unix::process::CommandExt;
  log::warn!("sandbox: refusing to run {}: {message}", program.display());
  let mut cmd = std::process::Command::new(program);
  let text = format!("{message}\n").into_bytes();
  // SAFETY: runs in the child between fork and exec. `write` and `_exit` are async-signal-safe system calls, and the
  // buffer was allocated before the fork and stays alive in the closure.
  unsafe {
    cmd.pre_exec(move || {
      libc::write(2, text.as_ptr().cast(), text.len());
      libc::_exit(126);
    });
  }
  cmd
}

// Test-only: the Landlock ABI and bubblewrap location this thread's sandbox sees, in place of the host's.
#[cfg(all(target_os = "linux", test))]
thread_local! {
  pub(crate) static LINUX_PROBE: std::cell::RefCell<Option<(i32, Option<PathBuf>)>> = const { std::cell::RefCell::new(None) };
}

/// The kernel's Landlock ABI and, only where it could be chosen, bubblewrap's location. A test replaces both for its
/// own thread through `LINUX_PROBE`.
#[cfg(target_os = "linux")]
fn linux_probe(force_bwrap: bool) -> (i32, Option<PathBuf>) {
  #[cfg(test)]
  if let Some(p) = LINUX_PROBE.with(|p| p.borrow().clone()) {
    return p;
  }
  let abi = super::landlock::abi_version();
  (abi, if force_bwrap || abi < 1 { find_bwrap() } else { None })
}
