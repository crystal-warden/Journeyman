//! Aggregate resource limits for a run, where the host gives us a cgroup to set them in.
//!
//! `RLIMIT_AS` and `RLIMIT_NPROC` (`process.rs`) are per-process and per-user: they stop one runaway allocation and
//! a fork bomb, but not a run that spreads a gigabyte across many small processes. A cgroup v2 `memory.max` and
//! `pids.max` cap the WHOLE run at once. We get one without privilege by asking the user's systemd manager to put the
//! run's process in a transient scope with those properties set: systemd owns the move, so no cgroup delegation to
//! the app is needed.
//!
//! **The move happens before the run executes learner code.** The child is held in `pre_exec` on a pipe: it writes
//! its pid to the parent and blocks until the parent has created the scope AND confirmed, by reading
//! `/proc/<pid>/cgroup`, that the child is now inside it; only then does the child `exec`. So `pids.max` and
//! `memory.max` are in force from the run's first instruction, and no short run can exit before the move and leave an
//! empty scope behind. The earlier version moved the child AFTER spawn: a quick run exited before the move (leaving
//! an empty scope systemd never collected) and every run's first instructions ran uncapped.
//!
//! The scope is created with `CollectMode=inactive-or-failed`, so systemd collects it once its processes are gone,
//! and the app also `StopUnit`s it when the run ends (`stop_run`). A start-up sweep stops empty
//! `journeyman-run-*.scope` units a dead instance left (`sweep_empty_scopes`).
//!
//! Best-effort about AVAILABILITY, strict about CONFINEMENT. If there is genuinely no cgroup v2 or user systemd, the
//! run proceeds under the per-process rlimits and the wall clock (logged once). But where systemd IS available and
//! the scope cannot be created or confirmed, the run is refused (the child is killed before it execs) rather than run
//! uncapped — a learner's hostile code never runs outside the cap on a host that was supposed to have one.
//!
//! Off by default so the unit-test suite does not create a scope per spawned helper; `enable()` turns it on for the
//! running app (and the containment tests drive the confined spawn directly).

#![cfg(target_os = "linux")]

use crate::sandbox::ResourceLimits;
use std::collections::BTreeMap;
use std::io;
use std::os::fd::{AsRawFd, OwnedFd};
use std::os::unix::process::CommandExt;
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicU64, Ordering};
use std::sync::Mutex;

static ENABLED: AtomicBool = AtomicBool::new(false);
/// 0 unknown, 1 available, 2 unavailable. Probed once, so a host without user systemd pays one failed call, not one
/// per run.
static AVAILABLE: AtomicU8 = AtomicU8::new(0);
static LOGGED: AtomicBool = AtomicBool::new(false);

/// The scope unit each live run's leader pid was put in, so `stop_run` can `StopUnit` it promptly when the run ends.
static SCOPES: Mutex<BTreeMap<u32, String>> = Mutex::new(BTreeMap::new());

/// Which aggregate mechanism a run got, for the log and the tests.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mechanism {
  /// A transient scope with `memory.max`, `memory.swap.max=0` and `pids.max`, confirmed before the run exec'd.
  Cgroup,
  /// No cgroup on this host: the per-process `RLIMIT_AS`/`RLIMIT_NPROC` and the wall clock only.
  RlimitOnly,
}

/// Turn the cgroup path on for this process (the app at start-up). Off in unit tests, so they do not ask systemd for
/// a scope per spawned helper.
pub fn enable() {
  ENABLED.store(true, Ordering::SeqCst);
}

pub fn is_enabled() -> bool {
  ENABLED.load(Ordering::SeqCst)
}

/// Whether the user's systemd manager and cgroup v2 are usable. Probed once.
fn available() -> bool {
  match AVAILABLE.load(Ordering::SeqCst) {
    1 => return true,
    2 => return false,
    _ => {}
  }
  let ok = std::path::Path::new("/sys/fs/cgroup/cgroup.controllers").exists()
    && Command::new("busctl")
      .args(["--user", "--no-pager", "list"])
      .stdout(std::process::Stdio::null())
      .stderr(std::process::Stdio::null())
      .status()
      .map(|s| s.success())
      .unwrap_or(false);
  AVAILABLE.store(if ok { 1 } else { 2 }, Ordering::SeqCst);
  ok
}

/// The run's aggregate process/thread ceiling. Above a cold build's needs (cargo, a rustc per crate, the linker and
/// their threads), below what a fork bomb reaches; the `pids` controller counts threads too, so it is not tiny.
fn tasks_max(limits: &ResourceLimits) -> u64 {
  limits.extra_procs.saturating_add(128)
}

/// What the learner reads when a run is refused because it could not be confined. The run never started and nothing
/// they wrote is at fault. Plain words, with no colons, semicolons or dashes.
pub const CONFINE_REFUSED: &str = "Your program was not started, because Journeyman could not put it inside its safety limits on this computer. Nothing in your code caused this. Run it again. If it happens again, sign out of your Linux session and back in, or restart the computer, so the session service starts fresh.";

/// Whether a spawn error is the refusal above, so the caller can show it without a technical prefix.
pub fn is_confine_refusal(e: &io::Error) -> bool {
  e.to_string() == CONFINE_REFUSED
}

/// Spawn `cmd` as a run, confined to a cgroup where this host and the app allow it. When the cgroup path is off
/// (unit tests) or genuinely unavailable, this is a plain spawn under the per-process rlimits. When it is on and
/// available, the child is moved into a fresh scope and confirmed there BEFORE it execs; if that cannot be done the
/// run is refused (`Err`) rather than run uncapped.
pub fn spawn_confined(mut cmd: Command, limits: &ResourceLimits) -> io::Result<Child> {
  if !is_enabled() || !available() {
    log_once(Mechanism::RlimitOnly, "cgroup path off or no user systemd");
    return cmd.spawn();
  }
  confined_spawn(cmd, limits).map(|(child, _unit)| child)
}

/// As `spawn_confined` but always attempts the scope (ignoring the process-global enable flag) and hands back the
/// scope's unit name and the mechanism, for the containment tests. `RlimitOnly` only when systemd is unavailable.
#[cfg(test)]
pub(crate) fn spawn_confined_forced(mut cmd: Command, limits: &ResourceLimits) -> io::Result<(Child, Mechanism, Option<String>)> {
  if !available() {
    return cmd.spawn().map(|c| (c, Mechanism::RlimitOnly, None));
  }
  let (child, unit) = confined_spawn(cmd, limits)?;
  Ok((child, Mechanism::Cgroup, Some(unit)))
}

/// The pipe dance: fork the child held in `pre_exec`, create the scope around its pid, confirm membership, then
/// release it to `exec`. Returns the child and the scope unit name. `Err` (run refused) if the scope cannot be
/// created or confirmed; the held child is killed so it never execs learner code.
fn confined_spawn(mut cmd: Command, limits: &ResourceLimits) -> io::Result<(Child, String)> {
  // pid pipe: child -> parent (the child's own pid). go pipe: parent -> child (one byte: 'g' go, 'k' abort).
  let (pid_r, pid_w) = pipe_cloexec()?;
  let (go_r, go_w) = pipe_cloexec()?;
  let pid_w_raw = pid_w.as_raw_fd();
  let go_r_raw = go_r.as_raw_fd();

  // SAFETY: runs in the forked child before exec. Only async-signal-safe work: it holds the two OwnedFds it moved in
  // (so the fds stay open), writes its pid and reads one byte with raw read/write, and allocates nothing and takes no
  // lock. Returning Err makes std abort the exec and `_exit`, so a refused run never executes learner code.
  unsafe {
    cmd.pre_exec(move || {
      let _hold = (&pid_w, &go_r);
      let pid = libc::getpid() as i32;
      write_all(pid_w_raw, &pid.to_ne_bytes())?;
      let mut go = [0u8; 1];
      read_one(go_r_raw, &mut go)?;
      if go[0] == b'g' {
        Ok(())
      } else {
        Err(io::Error::from_raw_os_error(libc::EPERM))
      }
    });
  }

  // spawn blocks until the child execs, which waits for 'go'; do the scope work on this thread while it blocks.
  let spawn_handle = std::thread::spawn(move || cmd.spawn());

  // The child's pid, read from the pipe (not from the Child, which spawn has not returned yet).
  let child_pid = match read_pid(pid_r.as_raw_fd(), 5000) {
    Some(p) => p,
    None => {
      // Nothing was written: spawn failed before pre_exec, or the child died. Join to surface the real error.
      drop(go_w);
      return match join_spawn(spawn_handle) {
        Ok(child) => {
          // It did start but we missed the pid; without a confirmed scope, refuse it.
          kill(child.id() as i32);
          Err(io::Error::other("could not read the run's pid to confine it"))
        }
        Err(e) => Err(e),
      };
    }
  };

  let unit = format!("journeyman-run-{child_pid}-{}.scope", NEXT.fetch_add(1, Ordering::Relaxed));
  if start_scope_and_confirm(child_pid, &unit, limits) {
    SCOPES.lock().unwrap_or_else(|e| e.into_inner()).insert(child_pid as u32, unit.clone());
    let _ = write_all(go_w.as_raw_fd(), b"g");
    drop(go_w);
    log_once(Mechanism::Cgroup, "transient scope with memory.max and pids.max, confirmed before exec");
    let child = join_spawn(spawn_handle)?;
    Ok((child, unit))
  } else {
    // Fail closed: tell the child to abort, kill it to be sure, and stop any half-created scope.
    let _ = write_all(go_w.as_raw_fd(), b"k");
    drop(go_w);
    kill(child_pid);
    stop_unit(&unit);
    let _ = join_spawn(spawn_handle);
    log::warn!("Refused a learner run: its cgroup scope could not be created or confirmed, and running it uncapped is not allowed on a host with systemd.");
    Err(io::Error::other(CONFINE_REFUSED))
  }
}

fn join_spawn(handle: std::thread::JoinHandle<io::Result<Child>>) -> io::Result<Child> {
  handle.join().unwrap_or_else(|_| Err(io::Error::other("the spawn thread panicked")))
}

/// Create the scope around `pid` with the run's caps, then wait (polling `/proc/<pid>/cgroup`) until the child is
/// really inside it. Returns whether confinement is confirmed.
fn start_scope_and_confirm(pid: i32, unit: &str, limits: &ResourceLimits) -> bool {
  let mem_bytes = limits.address_space_mb.saturating_mul(1024 * 1024);
  let pids = tasks_max(limits);
  let ok = Command::new("busctl")
    .args([
      "--user", "call", "org.freedesktop.systemd1", "/org/freedesktop/systemd1",
      "org.freedesktop.systemd1.Manager", "StartTransientUnit", "ssa(sv)a(sa(sv))",
      unit, "fail", "5",
      "PIDs", "au", "1", &pid.to_string(),
      "MemoryMax", "t", &mem_bytes.to_string(),
      "MemorySwapMax", "t", "0",
      "TasksMax", "t", &pids.to_string(),
      "CollectMode", "s", "inactive-or-failed",
      "0",
    ])
    .stdout(std::process::Stdio::null())
    .stderr(std::process::Stdio::piped())
    .output();
  let ok = match ok {
    Ok(out) if out.status.success() => true,
    Ok(out) => {
      log::warn!("busctl could not create the run's cgroup scope ({}): {}", out.status, String::from_utf8_lossy(&out.stderr).trim());
      false
    }
    Err(e) => {
      log::warn!("busctl could not be started to create the run's cgroup scope: {e}");
      false
    }
  };
  if !ok {
    return false;
  }
  // The move is a systemd job that runs after StartTransientUnit returns, and it lands within a few milliseconds:
  // wait for the child's line to name the unit, looking at once and then every `CONFIRM_POLL`, for up to the same
  // three seconds as before. The poll was 75 ms, which was most of what the scope added to a run (95 of 97 ms on an
  // aarch64 Linux workstation: busctl 6 ms, the move visible at 12 ms, the two `systemctl` calls that stop the scope 11 ms).
  let deadline = std::time::Instant::now() + CONFIRM_WITHIN;
  loop {
    if proc_in_scope(pid, unit) {
      return true;
    }
    if std::time::Instant::now() >= deadline {
      log::warn!("The run was not seen inside its cgroup scope {unit} within {CONFIRM_WITHIN:?}.");
      return false;
    }
    std::thread::sleep(CONFIRM_POLL);
  }
}

/// How often the move into the scope is looked for, and how long before the run is refused for not being confirmed.
const CONFIRM_POLL: std::time::Duration = std::time::Duration::from_millis(3);
const CONFIRM_WITHIN: std::time::Duration = std::time::Duration::from_secs(3);

/// Whether `/proc/<pid>/cgroup` names `unit` (the child is inside the scope).
fn proc_in_scope(pid: i32, unit: &str) -> bool {
  std::fs::read_to_string(format!("/proc/{pid}/cgroup")).map(|c| c.contains(unit)).unwrap_or(false)
}

/// Stop (and so collect) the scope a run's leader pid was put in, when the run ends. Best-effort;
/// `CollectMode=inactive-or-failed` would also collect it once empty. The two `systemctl` calls take the run's caller
/// no longer: the run has ended (its group is killed before its leader is reaped, and the syscall filter keeps its
/// processes in that group), so nothing waits on the scope, and the output is already in hand. A scope this thread
/// does not get to before the app exits is stopped by the next launch's `sweep_empty_scopes`.
pub fn stop_run(pid: u32) {
  let unit = SCOPES.lock().unwrap_or_else(|e| e.into_inner()).remove(&pid);
  if let Some(unit) = unit {
    if std::thread::Builder::new().name("scope-stop".into()).spawn({
      let unit = unit.clone();
      move || stop_unit(&unit)
    }).is_err() {
      stop_unit(&unit); // no thread to be had: do it here
    }
  }
}

fn stop_unit(unit: &str) {
  let run = |verb: &str| {
    let _ = Command::new("systemctl")
      .args(["--user", verb, unit])
      .stdout(std::process::Stdio::null())
      .stderr(std::process::Stdio::null())
      .status();
  };
  // `stop` collects a running or empty scope; a scope whose last process already died sits in `failed` until
  // `reset-failed` removes it (a plain `stop` leaves it listed). Do both; the one that does not apply is a harmless no-op.
  run("stop");
  run("reset-failed");
}

/// Stop this user's empty `journeyman-run-*.scope` units — left by a previous instance that crashed or was killed
/// before it could stop them. A unit with live processes (a running instance's current run) has `TasksCurrent > 0`
/// and is left alone. Returns how many were stopped.
pub fn sweep_empty_scopes() -> usize {
  if !std::path::Path::new("/sys/fs/cgroup/cgroup.controllers").exists() {
    return 0;
  }
  let listing = Command::new("systemctl")
    .args(["--user", "list-units", "--all", "--plain", "--no-legend", "--no-pager", "journeyman-run-*.scope"])
    .output();
  let Ok(out) = listing else { return 0 };
  let text = String::from_utf8_lossy(&out.stdout);
  let mut stopped = 0;
  for line in text.lines() {
    let Some(unit) = line.split_whitespace().next() else { continue };
    if !unit.starts_with("journeyman-run-") || !unit.ends_with(".scope") {
      continue;
    }
    let tasks = Command::new("systemctl")
      .args(["--user", "show", "-p", "TasksCurrent", "--value", unit])
      .output()
      .ok()
      .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
      .unwrap_or_default();
    // "0" (empty) or "[not set]"/"" (no tasks accounted) => a leftover with nothing running in it.
    let empty = tasks.is_empty() || tasks == "0" || tasks == "[not set]";
    if empty {
      stop_unit(unit);
      stopped += 1;
    }
  }
  if stopped > 0 {
    log::warn!("Stopped {stopped} empty learner-run cgroup scope(s) left by an earlier instance.");
  }
  stopped
}

fn kill(pid: i32) {
  if pid > 1 {
    // SAFETY: integers only; a positive single pid this function created.
    unsafe {
      libc::kill(pid, libc::SIGKILL);
    }
  }
}

fn log_once(mechanism: Mechanism, why: &str) -> Mechanism {
  if !LOGGED.swap(true, Ordering::SeqCst) {
    match mechanism {
      Mechanism::Cgroup => log::info!("Runs are capped by a cgroup ({why}): aggregate memory and process count."),
      Mechanism::RlimitOnly => {
        log::info!("Runs are capped by per-process rlimits only ({why}): no aggregate cgroup cap on this host.")
      }
    }
  }
  mechanism
}

static NEXT: AtomicU64 = AtomicU64::new(0);

// ---------------------------------------------------------------- small fd helpers

fn pipe_cloexec() -> io::Result<(OwnedFd, OwnedFd)> {
  use std::os::fd::FromRawFd;
  let mut fds = [0 as libc::c_int; 2];
  // SAFETY: pipe2 writes two fds into the stack array; O_CLOEXEC closes them at execve (after pre_exec has used them).
  if unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC) } != 0 {
    return Err(io::Error::last_os_error());
  }
  // SAFETY: both fds were just created by pipe2 and are owned solely here.
  Ok(unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) })
}

/// Write every byte to a raw fd, retrying EINTR/short writes. Async-signal-safe (for `pre_exec`).
fn write_all(fd: libc::c_int, mut buf: &[u8]) -> io::Result<()> {
  while !buf.is_empty() {
    // SAFETY: write to an open fd from a valid slice; a plain system call.
    let n = unsafe { libc::write(fd, buf.as_ptr() as *const libc::c_void, buf.len()) };
    if n > 0 {
      buf = &buf[n as usize..];
    } else if n < 0 {
      // SAFETY: errno location read.
      let e = unsafe { *libc::__errno_location() };
      if e == libc::EINTR {
        continue;
      }
      return Err(io::Error::from_raw_os_error(e));
    } else {
      return Err(io::Error::from_raw_os_error(libc::EPIPE));
    }
  }
  Ok(())
}

/// Read exactly one byte from a raw fd, retrying EINTR. EOF (parent closed without a go byte) is an abort. Async-
/// signal-safe (for `pre_exec`).
fn read_one(fd: libc::c_int, buf: &mut [u8; 1]) -> io::Result<()> {
  loop {
    // SAFETY: read one byte into a valid stack buffer from an open fd.
    let n = unsafe { libc::read(fd, buf.as_mut_ptr() as *mut libc::c_void, 1) };
    if n == 1 {
      return Ok(());
    }
    if n == 0 {
      return Err(io::Error::from_raw_os_error(libc::EPERM));
    }
    // SAFETY: errno location read.
    let e = unsafe { *libc::__errno_location() };
    if e != libc::EINTR {
      return Err(io::Error::from_raw_os_error(e));
    }
  }
}

/// Read a 4-byte pid from `fd`, waiting up to `timeout_ms` for it. `None` if nothing arrives in time.
fn read_pid(fd: libc::c_int, timeout_ms: i32) -> Option<i32> {
  let mut pfd = libc::pollfd { fd, events: libc::POLLIN, revents: 0 };
  // SAFETY: poll on one stack pollfd.
  let r = unsafe { libc::poll(&mut pfd, 1, timeout_ms) };
  if r <= 0 {
    return None;
  }
  let mut buf = [0u8; 4];
  let mut got = 0;
  while got < 4 {
    // SAFETY: read into the remaining part of a valid stack buffer.
    let n = unsafe { libc::read(fd, buf[got..].as_mut_ptr() as *mut libc::c_void, 4 - got) };
    if n > 0 {
      got += n as usize;
    } else if n == 0 {
      return None;
    } else {
      // SAFETY: errno location read.
      let e = unsafe { *libc::__errno_location() };
      if e == libc::EINTR {
        continue;
      }
      return None;
    }
  }
  Some(i32::from_ne_bytes(buf))
}

#[cfg(test)]
mod refusal_message_tests {
  use super::*;

  #[test]
  fn the_refusal_tells_a_learner_what_happened_and_what_to_do() {
    assert!(CONFINE_REFUSED.contains("was not started"));
    assert!(CONFINE_REFUSED.contains("Nothing in your code caused this"));
    assert!(CONFINE_REFUSED.contains("Run it again"));
    assert!(!CONFINE_REFUSED.contains("cgroup"), "no jargon for the learner");
    assert!(!CONFINE_REFUSED.contains([':', ';', '-', '\u{2014}', '\u{2013}']));
    assert!(is_confine_refusal(&io::Error::other(CONFINE_REFUSED)));
    assert!(!is_confine_refusal(&io::Error::other("something else")));
  }
}
