//! Process lifetime: nothing a learner's run starts outlives the run, the app, or a crash of the app.
//!
//! Three layers, each catching what the one before can miss:
//!
//! 1. **At the end of a run.** When the run's first process (its group's leader) exits, what it left behind in its
//!    process group is killed before the leader is reaped, while the leader's zombie still holds the group id
//!    (`leader_exited`, `kill_group`). A program that started a server in the background no longer keeps it.
//! 2. **When the app ends, however it ends.** A small reaper process, forked once when the app starts (while it is
//!    still small and single-threaded), holds one end of a socket whose other end only the app holds. Every
//!    sandboxed process registers its process group with the reaper from inside the child, before it executes, so no
//!    caller can forget. When the app exits, crashes or is killed with SIGKILL, the kernel closes the app's end; the
//!    reaper reads end-of-file and kills every registered group (and, on Linux, the learner cgroup) before it exits.
//!    Linux has `PR_SET_PDEATHSIG`, but it fires when the *thread* that forked the child exits, and Tauri commands run
//!    on pool threads that retire when idle, so it would have killed live runs; it also reaches only the direct child.
//!    The socket works the same on Linux and macOS, and reaches the whole group.
//! 3. **At quit and at the next launch.** Every sandboxed process carries `JOURNEYMAN_RUN=<this instance's token>`
//!    in its environment. At quit the app kills every process that carries its token, and each launch kills the
//!    processes that carry the token of an earlier instance that is no longer running (recorded in
//!    `<app data>/runs/`). This is what catches a process that left its group where nothing refuses that (macOS has
//!    no syscall filter) and kept its environment.
//!
//! The reaper also holds the app's *single* processes that must not outlive it (the mentor's model server), which
//! register by pid rather than by group (`register_pid`): the server is started by the shell plugin in the app's own
//! group, which the reaper must never signal.
//!
//! On Linux the syscall filter refuses `setsid` and `setpgid` (`seccomp.rs`), so a run's processes cannot leave its
//! group, and the learner cgroup (`cgroup.rs`), where systemd delegates one, holds them even if they could. Windows
//! needs none of this: the cage runs in the app's kill-on-close Job Object (`wincage`).

#[cfg(unix)]
use std::os::fd::RawFd;
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::sync::atomic::{AtomicI32, Ordering};

/// The environment variable every sandboxed process carries, naming the app instance that started it.
pub const RUN_TOKEN_ENV: &str = "JOURNEYMAN_RUN";

/// This app instance's token: 128 random bits, hex. Learner code can read it; it grants nothing, it only marks.
pub fn instance_token() -> &'static str {
  static TOKEN: std::sync::OnceLock<String> = std::sync::OnceLock::new();
  TOKEN.get_or_init(|| {
    let mut bytes = [0u8; 16];
    let read = std::fs::File::open("/dev/urandom").and_then(|mut f| std::io::Read::read_exact(&mut f, &mut bytes));
    if read.is_err() {
      // Windows, which never sweeps by token: the process id and the clock are unique enough to mark with.
      let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
      bytes[..8].copy_from_slice(&(now as u64).to_le_bytes());
      bytes[8..12].copy_from_slice(&std::process::id().to_le_bytes());
    }
    crate::encoding::hex(&bytes)
  })
}

// ------------------------------------------------------------------------------------------------ the reaper

#[cfg(unix)]
static APP_END: AtomicI32 = AtomicI32::new(-1);
#[cfg(unix)]
static REAPER_PID: AtomicI32 = AtomicI32::new(0);
#[cfg(unix)]
static REAPER_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
/// The single processes registered with `register_pid`, so a reaper that had to be started again is told of them again.
#[cfg(unix)]
static REGISTERED_PIDS: std::sync::Mutex<Vec<i32>> = std::sync::Mutex::new(Vec::new());

/// One record on the reaper's socket: an opcode and a process group id.
#[cfg(unix)]
const RECORD: usize = 8;
#[cfg(unix)]
const OP_ADD: u8 = b'A';
#[cfg(unix)]
const OP_KILL_ALL: u8 = b'X';
/// A single process (not a group) to kill when the app ends, and its removal.
#[cfg(unix)]
const OP_ADD_PID: u8 = b'P';
#[cfg(unix)]
const OP_DEL_PID: u8 = b'Q';
/// Single processes the reaper holds at once (the model server, and one a test starts beside it).
#[cfg(unix)]
const MAX_PIDS: usize = 16;
/// More groups than the app ever runs at once (three terminal tabs, a few servers, a test run, the language tools).
#[cfg(unix)]
const MAX_GROUPS: usize = 512;

/// Start the reaper, or restart it if it died. Call at the very start of the app, before any thread or window exists,
/// so the forked reaper holds a copy of a small process (its pages are shared until the app writes them, and the app
/// then pays for its own copies). Later calls only check it is alive; a restart forks the app as it is then, which is
/// safe (the reaper allocates nothing and takes no lock) but holds more memory, and happens only if something killed
/// the reaper.
#[cfg(unix)]
pub fn start() {
  let _held = REAPER_LOCK.lock().unwrap_or_else(|e| e.into_inner());
  let pid = REAPER_PID.load(Ordering::SeqCst);
  if pid > 0 {
    // SAFETY: waitpid with WNOHANG on our own child's pid; it writes only the stack integer it is given.
    let mut status = 0;
    let reaped = unsafe { libc::waitpid(pid, &mut status, libc::WNOHANG) };
    // 0: still running. -1: not ours to wait for any more (something else reaped children), so ask the kernel.
    // SAFETY: signal 0 delivers nothing; pid is a positive single process.
    if reaped == 0 || (reaped < 0 && unsafe { libc::kill(pid, 0) } == 0) {
      return;
    }
    log::warn!("The process reaper (pid {pid}) is gone; starting another.");
  }
  match spawn_reaper() {
    Ok((reaper, app_end)) => {
      let old = APP_END.swap(app_end, Ordering::SeqCst);
      REAPER_PID.store(reaper, Ordering::SeqCst);
      if old >= 0 {
        // SAFETY: the old app end is ours and no longer published; closing it ends nothing (its reaper is gone).
        unsafe { libc::close(old) };
        // A reaper that starts again knows nothing of the single processes the old one held.
        let held: Vec<i32> = REGISTERED_PIDS.lock().unwrap_or_else(|e| e.into_inner()).clone();
        for pid in held {
          send_record(app_end, OP_ADD_PID, pid, None);
        }
      }
    }
    Err(e) => log::warn!("Could not start the process reaper ({e}): a crash of the app could leave a learner's program running until the next launch."),
  }
}

#[cfg(not(unix))]
pub fn start() {}

/// The app's end of the reaper's socket, starting the reaper on first use and again if it has died; -1 if there is
/// none. Checked on every call: a reaper that something killed (a learner's program on macOS, which has no signal
/// guard) used to leave every later run registering with a dead socket until the app was restarted. The check is a
/// lock and one `waitpid`.
#[cfg(unix)]
pub(crate) fn app_end() -> RawFd {
  start();
  APP_END.load(Ordering::SeqCst)
}

/// The reaper's process id, for tests and the log.
#[cfg(unix)]
pub fn reaper_pid() -> Option<i32> {
  let pid = REAPER_PID.load(Ordering::SeqCst);
  (pid > 0).then_some(pid)
}

/// Send one record (and optionally a file descriptor) to the reaper. Usable after fork: no allocation, no lock.
#[cfg(unix)]
fn send_record(fd: RawFd, op: u8, pgid: i32, pass_fd: Option<RawFd>) -> bool {
  if fd < 0 {
    return false;
  }
  let mut rec = [0u8; RECORD];
  rec[0] = op;
  rec[4..8].copy_from_slice(&pgid.to_ne_bytes());
  // SAFETY: msghdr, iovec and the control buffer are stack values that outlive the call; the iovec points at `rec`
  // (8 bytes) and the control buffer is sized by CMSG_SPACE for exactly one int. sendmsg does not keep any pointer.
  unsafe {
    let mut iov = libc::iovec { iov_base: rec.as_mut_ptr() as *mut libc::c_void, iov_len: RECORD };
    let mut msg: libc::msghdr = std::mem::zeroed();
    msg.msg_iov = &mut iov;
    msg.msg_iovlen = 1;
    let mut control = [0u64; 4]; // 32 bytes, aligned, >= CMSG_SPACE(4) on every target
    if let Some(passed) = pass_fd {
      msg.msg_control = control.as_mut_ptr() as *mut libc::c_void;
      msg.msg_controllen = libc::CMSG_SPACE(std::mem::size_of::<RawFd>() as u32) as _;
      let cmsg = libc::CMSG_FIRSTHDR(&msg);
      (*cmsg).cmsg_level = libc::SOL_SOCKET;
      (*cmsg).cmsg_type = libc::SCM_RIGHTS;
      (*cmsg).cmsg_len = libc::CMSG_LEN(std::mem::size_of::<RawFd>() as u32) as _;
      std::ptr::write_unaligned(libc::CMSG_DATA(cmsg) as *mut RawFd, passed);
    }
    // Linux has MSG_NOSIGNAL. macOS has no such flag: a socket there says the same with SO_NOSIGPIPE, set on both
    // ends in `spawn_reaper`, so a send to a reaper that has died fails with EPIPE instead of raising SIGPIPE in the
    // forked child before it executes (which ended every run at once, with no output, until the app restarted).
    #[cfg(target_os = "linux")]
    let flags = libc::MSG_NOSIGNAL | libc::MSG_DONTWAIT;
    #[cfg(not(target_os = "linux"))]
    let flags = libc::MSG_DONTWAIT;
    libc::sendmsg(fd, &msg, flags) == RECORD as isize
  }
}

/// Register the calling process's group with the reaper. Runs in the forked child, before exec.
#[cfg(unix)]
fn register_self_after_fork(fd: RawFd) {
  // SAFETY: getpgid(0) is a plain system call about the calling process.
  let pgid = unsafe { libc::getpgid(0) };
  if pgid > 1 {
    send_record(fd, OP_ADD, pgid, None);
  }
}

/// Ask the reaper to kill every registered group now (the app is quitting); it keeps running until the app ends.
#[cfg(unix)]
pub fn kill_all_registered() {
  send_record(APP_END.load(Ordering::SeqCst), OP_KILL_ALL, 0, None);
}

/// Have the reaper kill the single process `pid` if the app ends without stopping it (SIGKILL, a crash, SIGTERM). For
/// the mentor's model server, which the shell plugin starts: it is not one of the learner's groups, and it used to
/// outlive a killed app (holding its port and a model's memory until the next launch found its pidfile). Call
/// `unregister_pid` when the process is stopped or has exited, so a pid the kernel hands out again is never killed.
#[cfg(unix)]
pub fn register_pid(pid: u32) {
  if pid <= 1 || pid > i32::MAX as u32 {
    return;
  }
  let pid = pid as i32;
  {
    let mut held = REGISTERED_PIDS.lock().unwrap_or_else(|e| e.into_inner());
    if !held.contains(&pid) {
      held.push(pid);
    }
  }
  send_record(app_end(), OP_ADD_PID, pid, None);
}

/// The process is stopped or gone: the reaper forgets it.
#[cfg(unix)]
pub fn unregister_pid(pid: u32) {
  let pid = pid as i32;
  REGISTERED_PIDS.lock().unwrap_or_else(|e| e.into_inner()).retain(|p| *p != pid);
  send_record(APP_END.load(Ordering::SeqCst), OP_DEL_PID, pid, None);
}

#[cfg(not(unix))]
pub fn register_pid(_pid: u32) {}
#[cfg(not(unix))]
pub fn unregister_pid(_pid: u32) {}

#[cfg(unix)]
fn spawn_reaper() -> std::io::Result<(i32, RawFd)> {
  let mut fds = [0 as RawFd; 2];
  // On Linux the pair is close-on-exec from the moment it exists, so a child that another thread forks at the same
  // time cannot carry either end past its exec. Other systems have no SOCK_CLOEXEC and set the flag just after.
  #[cfg(any(target_os = "linux", target_os = "android"))]
  let kind = libc::SOCK_STREAM | libc::SOCK_CLOEXEC;
  #[cfg(not(any(target_os = "linux", target_os = "android")))]
  let kind = libc::SOCK_STREAM;
  // SAFETY: socketpair writes two fds into the stack array it is given.
  if unsafe { libc::socketpair(libc::AF_UNIX, kind, 0, fds.as_mut_ptr()) } < 0 {
    return Err(std::io::Error::last_os_error());
  }
  let (app, reaper_end) = (fds[0], fds[1]);
  // The app's end must close when the app does, in every process: no child may inherit it past exec, or the reaper
  // would never read end-of-file. Where the pair could not be made close-on-exec at once, a child forked by another
  // thread between the socketpair and this fcntl could still inherit an end. That window remains on macOS.
  // SAFETY: fcntl on fds we just created.
  unsafe {
    libc::fcntl(app, libc::F_SETFD, libc::FD_CLOEXEC);
    libc::fcntl(reaper_end, libc::F_SETFD, libc::FD_CLOEXEC);
  }
  // macOS: a send on a socket whose peer has gone raises SIGPIPE unless the socket says not to. The option belongs to
  // the socket, and the reaper's end is inherited by the fork, so setting it here covers both ends and every child.
  #[cfg(target_os = "macos")]
  // SAFETY: setsockopt reads one stack int that outlives the call, on fds we just created.
  unsafe {
    let on: libc::c_int = 1;
    for fd in [app, reaper_end] {
      libc::setsockopt(fd, libc::SOL_SOCKET, libc::SO_NOSIGPIPE, &on as *const _ as *const libc::c_void, std::mem::size_of::<libc::c_int>() as libc::socklen_t);
    }
  }
  // SAFETY: fork. The child runs only `reaper_main`, which is async-signal-safe (system calls on stack values; no
  // allocation, no lock, no unwinding) and ends in _exit, so it never returns into code that assumes other threads.
  let pid = unsafe { libc::fork() };
  if pid < 0 {
    let e = std::io::Error::last_os_error();
    // SAFETY: closing the two fds we created.
    unsafe {
      libc::close(app);
      libc::close(reaper_end);
    }
    return Err(e);
  }
  if pid == 0 {
    // SAFETY: see above; never returns.
    unsafe { reaper_main(reaper_end) }
  }
  // SAFETY: the reaper holds its own copy; the app keeps only its end.
  unsafe { libc::close(reaper_end) };
  Ok((pid, app))
}

/// The reaper. Async-signal-safe throughout: it runs in a fork of a process that may have had other threads.
///
/// # Safety
/// Call only in a freshly forked child; never returns.
#[cfg(unix)]
unsafe fn reaper_main(sock: RawFd) -> ! {
  // Its own session: Ctrl+C in the terminal a developer started the app from, or the terminal closing, reaches the
  // app's group, not the reaper, which must outlive the app to clean up after it.
  libc::setsid();
  for sig in [
    libc::SIGINT, libc::SIGTERM, libc::SIGHUP, libc::SIGQUIT, libc::SIGPIPE, libc::SIGTSTP, libc::SIGTTIN, libc::SIGTTOU,
    libc::SIGUSR1, libc::SIGUSR2, libc::SIGALRM, libc::SIGCHLD,
  ] {
    libc::signal(sig, libc::SIG_IGN);
  }
  let mut empty: libc::sigset_t = std::mem::zeroed();
  libc::sigemptyset(&mut empty);
  libc::pthread_sigmask(libc::SIG_SETMASK, &empty, std::ptr::null_mut());
  #[cfg(target_os = "linux")]
  {
    libc::prctl(libc::PR_SET_NAME, c"jm-reaper".as_ptr() as libc::c_ulong, 0, 0, 0);
    // Not readable or traceable by the learner's code (same user): it is a copy of the app's memory.
    libc::prctl(libc::PR_SET_DUMPABLE, 0, 0, 0, 0);
  }
  // Every descriptor but the socket: the app's files, pipes and sockets must not be held open by the reaper.
  let max = libc::sysconf(libc::_SC_OPEN_MAX);
  let max = if max <= 0 || max > 65536 { 65536 } else { max as i32 };
  let mut fd = 0;
  while fd < max {
    if fd != sock {
      libc::close(fd);
    }
    fd += 1;
  }

  let mut groups = [0i32; MAX_GROUPS];
  let mut pids = [0i32; MAX_PIDS];
  let mut kill_fd: RawFd = -1;
  let mut pending = [0u8; RECORD];
  let mut have = 0usize;
  loop {
    let mut pfd = libc::pollfd { fd: sock, events: libc::POLLIN, revents: 0 };
    let ready = libc::poll(&mut pfd, 1, 1000);
    if ready == 0 {
      prune(&mut groups);
      prune_pids(&mut pids);
      continue;
    }
    if ready < 0 {
      if *errno() == libc::EINTR {
        continue;
      }
      break;
    }
    let mut buf = [0u8; 256];
    let mut control = [0u64; 8];
    let mut iov = libc::iovec { iov_base: buf.as_mut_ptr() as *mut libc::c_void, iov_len: buf.len() };
    let mut msg: libc::msghdr = std::mem::zeroed();
    msg.msg_iov = &mut iov;
    msg.msg_iovlen = 1;
    msg.msg_control = control.as_mut_ptr() as *mut libc::c_void;
    msg.msg_controllen = std::mem::size_of_val(&control) as _;
    let n = libc::recvmsg(sock, &mut msg, 0);
    if n == 0 {
      break; // the app is gone
    }
    if n < 0 {
      if *errno() == libc::EINTR || *errno() == libc::EAGAIN {
        continue;
      }
      break;
    }
    // A passed descriptor (the cgroup's kill file); one at a time, the newest wins.
    let mut cmsg = libc::CMSG_FIRSTHDR(&msg);
    while !cmsg.is_null() {
      if (*cmsg).cmsg_level == libc::SOL_SOCKET && (*cmsg).cmsg_type == libc::SCM_RIGHTS {
        let passed = std::ptr::read_unaligned(libc::CMSG_DATA(cmsg) as *const RawFd);
        if kill_fd >= 0 {
          libc::close(kill_fd);
        }
        kill_fd = passed;
      }
      cmsg = libc::CMSG_NXTHDR(&msg, cmsg);
    }
    let n = n as usize;
    let mut i = 0usize;
    while i < n && i < buf.len() {
      pending[have] = buf[i];
      have += 1;
      i += 1;
      if have == RECORD {
        have = 0;
        let pgid = i32::from_ne_bytes([pending[4], pending[5], pending[6], pending[7]]);
        match pending[0] {
          OP_ADD => add(&mut groups, pgid),
          // The app is quitting: its runs' groups go now. The single processes (the model server) are stopped by
          // the app's own exit path and are the reaper's only if the app ends without it.
          OP_KILL_ALL => kill_all(&mut groups, kill_fd),
          OP_ADD_PID => add_pid(&mut pids, pgid),
          OP_DEL_PID => del_pid(&mut pids, pgid),
          _ => {}
        }
      }
    }
  }
  kill_all(&mut groups, kill_fd);
  kill_pids(&mut pids);
  libc::_exit(0)
}

#[cfg(unix)]
unsafe fn errno() -> *mut i32 {
  #[cfg(target_os = "linux")]
  {
    libc::__errno_location()
  }
  #[cfg(not(target_os = "linux"))]
  {
    libc::__error()
  }
}

#[cfg(unix)]
fn add(groups: &mut [i32; MAX_GROUPS], pgid: i32) {
  if pgid <= 1 || groups.contains(&pgid) {
    return;
  }
  if let Some(slot) = groups.iter_mut().find(|g| **g == 0) {
    *slot = pgid;
  }
}

#[cfg(unix)]
fn add_pid(pids: &mut [i32; MAX_PIDS], pid: i32) {
  if pid <= 1 || pids.contains(&pid) {
    return;
  }
  if let Some(slot) = pids.iter_mut().find(|p| **p == 0) {
    *slot = pid;
  }
}

#[cfg(unix)]
fn del_pid(pids: &mut [i32; MAX_PIDS], pid: i32) {
  for p in pids.iter_mut() {
    if *p == pid {
      *p = 0;
    }
  }
}

/// Forget single processes that no longer exist (a process that was reaped is gone; one that is a zombie still holds
/// its number, so it cannot be handed out again while it is listed).
#[cfg(unix)]
fn prune_pids(pids: &mut [i32; MAX_PIDS]) {
  for p in pids.iter_mut() {
    if *p > 1 {
      // SAFETY: signal 0 delivers nothing; p is a single positive pid.
      let gone = unsafe { libc::kill(*p, 0) } != 0 && unsafe { *errno() } == libc::ESRCH;
      if gone {
        *p = 0;
      }
    }
  }
}

#[cfg(unix)]
fn kill_pids(pids: &mut [i32; MAX_PIDS]) {
  for p in pids.iter_mut() {
    if *p > 1 {
      // SAFETY: integers only; a registered single pid, never 0, 1 or negative.
      unsafe { libc::kill(*p, libc::SIGKILL) };
    }
  }
}

/// Forget groups that no longer exist, so a number the kernel hands out again later is never signalled. A group's
/// number stays reserved while any member lives, so between two prunes (a second) it cannot change hands.
#[cfg(unix)]
fn prune(groups: &mut [i32; MAX_GROUPS]) {
  for g in groups.iter_mut() {
    if *g > 1 {
      // SAFETY: signal 0 delivers nothing; -g names a process group, and g > 1.
      let gone = unsafe { libc::kill(-*g, 0) } != 0 && unsafe { *errno() } == libc::ESRCH;
      if gone {
        *g = 0;
      }
    }
  }
}

#[cfg(unix)]
fn kill_all(groups: &mut [i32; MAX_GROUPS], kill_fd: RawFd) {
  if kill_fd >= 0 {
    // SAFETY: a one-byte write from a static string to a descriptor we hold.
    unsafe { libc::write(kill_fd, b"1".as_ptr() as *const libc::c_void, 1) };
  }
  for g in groups.iter_mut() {
    if *g > 1 {
      // SAFETY: integers only; a registered group id, never 0, 1 or negative.
      unsafe { libc::kill(-*g, libc::SIGKILL) };
    }
  }
  prune(groups);
}

/// Prepare `cmd` so its process is accounted for: its own process group (so the app and the reaper stop everything
/// it starts by signalling the group), registered with the reaper from inside the child, and marked with this
/// instance's token. Every sandboxed command goes through this (`wrap_sandboxed_command_in`).
pub(crate) fn account_for(cmd: &mut std::process::Command) {
  cmd.env(RUN_TOKEN_ENV, instance_token());
  #[cfg(windows)]
  {
    // Windows cannot register a group from the child, so the app puts the child in its kill-on-close job after spawn
    // (`bind_child_after_spawn`). The command still carries the token for the sweeps.
  }
  #[cfg(unix)]
  {
    use std::os::unix::process::CommandExt;
    cmd.process_group(0);
    let _ = app_end(); // start the reaper here, not after fork
    // SAFETY: runs in the child between fork and exec: an atomic load and two system calls on stack values; no
    // allocation, no lock. A failed send leaves the run unregistered, not refused: the token sweeps still find it.
    unsafe {
      cmd.pre_exec(|| {
        register_self_after_fork(APP_END.load(Ordering::SeqCst));
        Ok(())
      });
    }
  }
}

/// Windows: put an already-spawned run process in the app's kill-on-close Job Object, so it (and everything it starts,
/// including the cage and what the cage starts) dies when the app dies however it dies. The cage also watches the
/// app's pid and ends the run itself, so this is one of two independent guarantees. A no-op off Windows.
#[cfg(windows)]
pub fn bind_child_after_spawn(pid: u32) {
  crate::mentor::sidecar::bind_pid_to_app_job(pid);
}
#[cfg(not(windows))]
pub fn bind_child_after_spawn(_pid: u32) {}

// ------------------------------------------------------------------------------------------------ end of a run

#[cfg(unix)]
enum LeaderState {
  Running,
  Exited,
  Unavailable,
}

/// Peek at whether `child` has exited without reaping it, retrying on EINTR.
#[cfg(unix)]
fn leader_state(child: &std::process::Child) -> LeaderState {
  loop {
    // SAFETY: waitid writes only the zeroed stack siginfo. WNOWAIT leaves the child unreaped and WNOHANG returns at once.
    let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
    let r = unsafe {
      libc::waitid(libc::P_PID, child.id() as libc::id_t, &mut info, libc::WEXITED | libc::WNOHANG | libc::WNOWAIT)
    };
    if r == 0 {
      // SAFETY: siginfo_t was zero-initialized and populated by waitid.
      return if unsafe { info.si_pid() } != 0 { LeaderState::Exited } else { LeaderState::Running };
    }
    // SAFETY: errno is thread-local and valid after a failed syscall.
    if unsafe { *errno() } == libc::EINTR {
      continue;
    }
    return LeaderState::Unavailable;
  }
}

/// Whether the run's leader has exited, without reaping it. While its zombie stands, its pid, and so the group id,
/// cannot be handed to another process, so the group can still be signalled safely.
#[cfg(unix)]
pub fn leader_exited(child: &std::process::Child) -> bool {
  matches!(leader_state(child), LeaderState::Exited)
}

/// Poll `child` for exit and kill its process group before reaping it.
///
/// Checking `leader_exited` and then calling `try_wait` unconditionally leaves a race. If the leader exits between
/// the two calls, `try_wait` reaps it without signalling its group, so a background process that closed its pipes
/// outlives the run. Reaping only after `waitid(WNOWAIT)` sees the zombie closes that window.
pub fn try_wait_and_kill_group(child: &mut std::process::Child) -> std::io::Result<Option<std::process::ExitStatus>> {
  #[cfg(unix)]
  {
    match leader_state(child) {
      LeaderState::Running => Ok(None),
      LeaderState::Exited => {
        kill_group(child.id());
        child.try_wait()
      }
      LeaderState::Unavailable => child.try_wait(),
    }
  }
  #[cfg(not(unix))]
  {
    child.try_wait()
  }
}

/// Kill a run's whole process group. Call only while a member is known to be alive or the leader is an unreaped
/// zombie (`leader_exited`), so the id cannot belong to anyone else.
#[cfg(unix)]
pub fn kill_group(pgid: u32) {
  if pgid > 1 && pgid <= i32::MAX as u32 {
    // SAFETY: integers only; the id is a run's group, for the reason above.
    unsafe { libc::kill(-(pgid as i32), libc::SIGKILL) };
  }
}

/// Off unix there are no process groups to signal. Each caller also kills its own child.
#[cfg(not(unix))]
pub fn kill_group(_pgid: u32) {}

// ------------------------------------------------------------------------------------------------ sweeps by token

/// The processes (pid, process group) whose environment holds `RUN_TOKEN_ENV=<token>`. Only this user's processes
/// can be read, which are the only ones a learner's run could have started.
pub fn processes_with_token(token: &str) -> Vec<(i32, i32)> {
  let needle = format!("{RUN_TOKEN_ENV}={token}\0").into_bytes();
  let mut found = Vec::new();
  #[cfg(target_os = "linux")]
  {
    let Ok(dir) = std::fs::read_dir("/proc") else { return found };
    for entry in dir.flatten() {
      let Some(pid) = entry.file_name().to_str().and_then(|n| n.parse::<i32>().ok()) else { continue };
      if pid == std::process::id() as i32 {
        continue;
      }
      let Ok(env) = std::fs::read(format!("/proc/{pid}/environ")) else { continue };
      if !contains(&env, &needle) {
        continue;
      }
      if let Some(pgid) = linux_pgrp(pid) {
        found.push((pid, pgid));
      }
    }
  }
  #[cfg(target_os = "macos")]
  {
    for pid in macos::all_pids() {
      if pid == std::process::id() as i32 {
        continue;
      }
      if let Some(args) = macos::procargs(pid) {
        if contains(&args, &needle) {
          if let Some(info) = macos::bsdinfo(pid) {
            found.push((pid, info.pbi_pgid as i32));
          }
        }
      }
    }
  }
  let _ = &needle;
  found
}

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
  !needle.is_empty() && haystack.windows(needle.len()).any(|w| w == needle)
}

/// The process group of `pid`, from `/proc/<pid>/stat` (the field after the state, past the parenthesised name).
#[cfg(target_os = "linux")]
pub(crate) fn linux_pgrp(pid: i32) -> Option<i32> {
  let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
  let after = &stat[stat.rfind(')')? + 1..];
  // " S ppid pgrp ..."
  after.split_whitespace().nth(2)?.parse().ok()
}

/// Kill every process marked with `token`, and the groups they lead or belong to. Never this process's own group.
/// Returns how many processes carried the token.
pub fn sweep_token(token: &str) -> usize {
  #[cfg(unix)]
  {
    // SAFETY: getpgid(0) is a plain system call about this process.
    let own_group = unsafe { libc::getpgid(0) };
    let found = processes_with_token(token);
    for &(pid, pgid) in &found {
      if pgid > 1 && pgid != own_group {
        // SAFETY: integers only. The group has a live member that carries our token, so its id is the run's.
        unsafe { libc::kill(-pgid, libc::SIGKILL) };
      }
      if pid > 1 {
        // SAFETY: a single, positive pid that was just seen carrying our token.
        unsafe { libc::kill(pid, libc::SIGKILL) };
      }
    }
    found.len()
  }
  #[cfg(not(unix))]
  {
    let _ = token;
    0
  }
}

/// Where instances record their tokens: `<app data>/runs/<token>.owner`, holding the owning app's pid.
fn runs_dir(data_dir: &Path) -> PathBuf {
  data_dir.join("runs")
}

/// Record this instance (its token and pid), so the next launch can clean up after it if it crashes. Then, for every
/// earlier instance that is no longer running, kill what it left running and drop its record. `is_live_instance`
/// says whether a pid is a running Journeyman (`mentor::sidecar::is_other_app_instance`). Returns how many leftover
/// processes were killed.
pub fn record_and_sweep_previous(data_dir: &Path, is_live_instance: impl Fn(u32) -> bool) -> usize {
  let dir = runs_dir(data_dir);
  let _ = std::fs::create_dir_all(&dir);
  let own = instance_token();
  let _ = std::fs::write(dir.join(format!("{own}.owner")), std::process::id().to_string());
  let mut killed = 0;
  let Ok(entries) = std::fs::read_dir(&dir) else { return 0 };
  for entry in entries.flatten() {
    let path = entry.path();
    let Some(token) = path.file_stem().and_then(|s| s.to_str()).map(str::to_string) else { continue };
    if token == own || path.extension().and_then(|e| e.to_str()) != Some("owner") {
      continue;
    }
    // Only a token this app wrote (hex, 32 characters): a stray file names nothing to sweep.
    if token.len() != 32 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
      continue;
    }
    let owner = std::fs::read_to_string(&path).ok().and_then(|s| s.trim().parse::<u32>().ok());
    if owner.is_some_and(&is_live_instance) {
      continue;
    }
    killed += sweep_token(&token);
    let _ = std::fs::remove_file(&path);
  }
  killed
}

/// At quit: kill what this instance's runs left, by group (the reaper) and by token, and drop the record.
pub fn sweep_own_at_quit(data_dir: Option<&Path>) -> usize {
  #[cfg(unix)]
  kill_all_registered();
  let killed = sweep_token(instance_token());
  if let Some(dir) = data_dir {
    let _ = std::fs::remove_file(runs_dir(dir).join(format!("{}.owner", instance_token())));
  }
  killed
}

#[cfg(target_os = "macos")]
mod macos {
  /// Every pid on the machine, from the kernel's process table.
  pub fn all_pids() -> Vec<i32> {
    // SAFETY: a null buffer asks for the size in bytes; the second call fills at most `buf.len()` pids.
    unsafe {
      let n = libc::proc_listallpids(std::ptr::null_mut(), 0);
      if n <= 0 {
        return Vec::new();
      }
      let mut buf = vec![0i32; n as usize + 64];
      let got = libc::proc_listallpids(buf.as_mut_ptr() as *mut libc::c_void, (buf.len() * 4) as libc::c_int);
      if got <= 0 {
        return Vec::new();
      }
      buf.truncate(got as usize);
      buf.retain(|p| *p > 0);
      buf
    }
  }

  pub fn bsdinfo(pid: i32) -> Option<libc::proc_bsdinfo> {
    // SAFETY: proc_pidinfo fills at most `size` bytes of the zeroed struct it is given.
    unsafe {
      let mut info: libc::proc_bsdinfo = std::mem::zeroed();
      let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
      let n = libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, &mut info as *mut _ as *mut libc::c_void, size);
      (n == size).then_some(info)
    }
  }

  /// A process's arguments and environment (`KERN_PROCARGS2`), readable for the user's own processes.
  pub fn procargs(pid: i32) -> Option<Vec<u8>> {
    // SAFETY: sysctl reads `mib` (3 ints) and writes at most `len` bytes into `buf`, updating `len`.
    unsafe {
      let mut argmax: libc::c_int = 0;
      let mut size = std::mem::size_of::<libc::c_int>();
      let mut mib = [libc::CTL_KERN, libc::KERN_ARGMAX];
      if libc::sysctl(mib.as_mut_ptr(), 2, &mut argmax as *mut _ as *mut libc::c_void, &mut size, std::ptr::null_mut(), 0) != 0 {
        return None;
      }
      let mut buf = vec![0u8; argmax.max(4096) as usize];
      let mut len = buf.len();
      let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, pid];
      if libc::sysctl(mib.as_mut_ptr(), 3, buf.as_mut_ptr() as *mut libc::c_void, &mut len, std::ptr::null_mut(), 0) != 0 {
        return None;
      }
      buf.truncate(len);
      Some(buf)
    }
  }
}

#[cfg(all(test, unix))]
mod tests {
  use super::*;
  use std::os::unix::process::CommandExt;

  /// A reaper of our own (not the process-wide one, which other tests rely on), killed by its exact pid and reaped.
  fn dead_reaper() -> RawFd {
    let (pid, app) = spawn_reaper().expect("a reaper");
    // SAFETY: the exact pid of the child this test just started.
    unsafe { libc::kill(pid, libc::SIGKILL) };
    let mut status = 0;
    // SAFETY: waitpid on our own child, writing one stack int.
    unsafe { libc::waitpid(pid, &mut status, 0) };
    app
  }

  /// macOS raised SIGPIPE in the forked child (between fork and exec) when the reaper had died, so every later run ended
  /// at once with exit code -1 and no output until the app restarted. The child registers exactly as `account_for`'s
  /// `pre_exec` does, against a dead reaper, and must still run its program.
  #[test]
  fn a_run_registering_with_a_dead_reaper_still_runs() {
    let app = dead_reaper();
    let mut cmd = std::process::Command::new("/bin/sh");
    cmd.args(["-c", "echo ran"]);
    cmd.process_group(0);
    // SAFETY: as in `account_for`: an atomic-free copy of a descriptor number and system calls on stack values.
    unsafe {
      cmd.pre_exec(move || {
        register_self_after_fork(app);
        Ok(())
      });
    }
    let out = cmd.output().expect("the run starts");
    assert!(out.status.success(), "the child was ended before it ran: {:?}", out.status);
    assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "ran");
    // SAFETY: closing the descriptor this test owns.
    unsafe { libc::close(app) };
  }

  /// The send itself reports a dead reaper as a failure, to any caller, and never as a signal.
  #[test]
  fn sending_to_a_dead_reaper_fails_and_does_not_raise_sigpipe() {
    let app = dead_reaper();
    // If SIGPIPE were raised here it would end this test's thread's process; reaching the assert is the proof.
    assert!(!send_record(app, OP_ADD, 4242, None));
    assert!(!send_record(app, OP_ADD_PID, 4242, None));
    // SAFETY: closing the descriptor this test owns.
    unsafe { libc::close(app) };
  }

  /// Polling for exit kills the group before reaping the leader, even when the background child closed its pipes.
  #[test]
  fn try_wait_and_kill_group_kills_background_child_before_reaping() {
    let dir = crate::test_support::unique_dir("lifetime_try_wait");
    let pid_file = dir.join("bg.pid");
    let script = format!("sleep 300 </dev/null >/dev/null 2>&1 & echo $! > {}", pid_file.display());
    let mut cmd = std::process::Command::new("/bin/sh");
    cmd.args(["-c", &script]).process_group(0);
    let mut child = cmd.spawn().expect("spawn shell");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    let status = loop {
      if let Some(status) = try_wait_and_kill_group(&mut child).expect("poll child") {
        break status;
      }
      assert!(std::time::Instant::now() < deadline, "leader should exit");
      std::thread::sleep(std::time::Duration::from_millis(5));
    };
    assert!(status.success());
    let bg_pid: i32 = std::fs::read_to_string(&pid_file).expect("bg pid file").trim().parse().expect("bg pid");
    let gone_by = std::time::Instant::now() + std::time::Duration::from_secs(3);
    let mut alive = true;
    while std::time::Instant::now() < gone_by {
      // SAFETY: signal 0 checks whether the process exists without sending a signal.
      if unsafe { libc::kill(bg_pid, 0) } != 0 && unsafe { *errno() } == libc::ESRCH {
        alive = false;
        break;
      }
      std::thread::sleep(std::time::Duration::from_millis(20));
    }
    if alive {
      // SAFETY: clean up the exact pid this test started.
      unsafe { libc::kill(bg_pid, libc::SIGKILL) };
    }
    let _ = std::fs::remove_dir_all(&dir);
    assert!(!alive, "background child {bg_pid} survived try_wait_and_kill_group");
  }

  /// macOS: both ends of the socket are marked, because the option belongs to the socket and a fork inherits it.
  #[cfg(target_os = "macos")]
  #[test]
  fn both_ends_of_the_reapers_socket_refuse_sigpipe_on_macos() {
    let (pid, app) = spawn_reaper().expect("a reaper");
    let mut on: libc::c_int = 0;
    let mut len = std::mem::size_of::<libc::c_int>() as libc::socklen_t;
    // SAFETY: getsockopt writes one stack int and its length.
    let r = unsafe { libc::getsockopt(app, libc::SOL_SOCKET, libc::SO_NOSIGPIPE, &mut on as *mut _ as *mut libc::c_void, &mut len) };
    assert_eq!((r, on), (0, 1), "the app's end must carry SO_NOSIGPIPE");
    // SAFETY: the exact pid of the child this test started; then reaped.
    unsafe {
      libc::kill(pid, libc::SIGKILL);
      let mut status = 0;
      libc::waitpid(pid, &mut status, 0);
      libc::close(app);
    }
  }
}
