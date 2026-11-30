//! The seccomp user-notification supervisor: the system calls a BPF filter cannot decide by their registers alone.
//!
//! A classic-BPF filter sees a system call's number and its six argument registers, never the memory they point at
//! and never the process a pid names. Three questions need more, and the filter (`seccomp.rs`) hands exactly those
//! calls here with `SECCOMP_RET_USER_NOTIF`:
//!
//! - **Signals below Landlock ABI 6.** Is the target pid one of the run's own processes? A run is one process group
//!   (`process_group(0)`, and `setpgid`/`setsid` are refused), so the answer is the target's group. From ABI 6 Landlock
//!   scopes signals itself and nothing is routed.
//! - **chmod by path.** Is the file inside the workspace? The path is in the caller's memory and is resolved against
//!   its working directory or a descriptor.
//! - **bind, listen and connect in serve mode.** Is the address loopback? Landlock confines ports, not addresses, so a
//!   server on `0.0.0.0` was reachable from the LAN, and a client could reach a learner port on any host.
//! - **A file's times (`utimensat`).** Like chmod: is the file inside the workspace? Landlock has no right for times.
//!
//! WHERE IT RUNS. In the app, one thread per sandboxed command, never in the sandbox. The child installs its filter
//! with `SECCOMP_FILTER_FLAG_NEW_LISTENER` in `pre_exec` and passes the listener to that thread over a socket pair
//! (`install_and_hand_over`), then closes its own copy before it executes the learner's program, so no learner process
//! ever holds the listener. Every descendant inherits the filter and so reports to the same thread. The thread ends
//! when every process of the run is gone (the listener reports `POLLHUP`) and the command has been dropped.
//!
//! FAIL CLOSED. If the supervisor is gone the kernel answers every routed call with `ENOSYS`: refused, never allowed.
//! If the thread unwinds (a bug, or the test hook) every run it still serves is killed by group before the listener
//! closes. If the app itself dies the reaper (`lifetime.rs`) kills the runs. If the listener cannot be created or
//! handed over, the child refuses to execute at all.
//!
//! NO TRUST IN THE CALLER'S MEMORY. Nothing is answered with `SECCOMP_USER_NOTIF_FLAG_CONTINUE` when its safety rests on
//! memory or on a pid that could change hands: another thread of the caller could rewrite a path or an address after
//! the check and before the kernel reads it again. Such calls are EMULATED instead: the supervisor reads the arguments
//! once into its own memory, decides on that copy, performs the call itself on objects it holds (an `O_PATH`
//! descriptor for the file, the caller's own socket taken with `pidfd_getfd`, a pidfd for the target process) and
//! answers with the result. `SECCOMP_IOCTL_NOTIF_ID_VALID` after every read of the caller's memory or `/proc` entry
//! proves the caller was still the process that asked. CONTINUE is used only where the registers alone make it safe:
//! a signal to the caller's own process or own group, which cannot change hands while the caller waits in the call.

#![cfg(target_os = "linux")]

use std::ffi::CString;
use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
use std::os::unix::ffi::OsStrExt;
use std::path::Path;
use std::sync::OnceLock;

// ------------------------------------------------------------------------------------------------ kernel ABI

#[repr(C)]
#[derive(Clone, Copy)]
struct SeccompData {
  nr: i32,
  arch: u32,
  instruction_pointer: u64,
  args: [u64; 6],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct SeccompNotif {
  id: u64,
  pid: u32,
  flags: u32,
  data: SeccompData,
}

#[repr(C)]
struct SeccompNotifResp {
  id: u64,
  val: i64,
  error: i32,
  flags: u32,
}

#[repr(C)]
struct OpenHow {
  flags: u64,
  mode: u64,
  resolve: u64,
}

// _IOWR('!', 0, struct seccomp_notif), _IOWR('!', 1, struct seccomp_notif_resp), _IOW('!', 2, __u64), and the
// original _IOR spelling of the last, which kernels before 5.11 know (later ones accept both).
const SECCOMP_IOCTL_NOTIF_RECV: libc::c_ulong = 0xC050_2100;
const SECCOMP_IOCTL_NOTIF_SEND: libc::c_ulong = 0xC018_2101;
const SECCOMP_IOCTL_NOTIF_ID_VALID: libc::c_ulong = 0x4008_2102;
const SECCOMP_IOCTL_NOTIF_ID_VALID_OLD: libc::c_ulong = 0x8008_2102;
const SECCOMP_USER_NOTIF_FLAG_CONTINUE: u32 = 1;

const SECCOMP_SET_MODE_FILTER: libc::c_long = 1;
const SECCOMP_FILTER_FLAG_NEW_LISTENER: libc::c_long = 1 << 3;
/// Linux 5.19: once the supervisor has read a notification, only a fatal signal interrupts the waiting caller, so a
/// signal the supervisor delivers (or any other) cannot turn an emulated call into a restarted one.
const SECCOMP_FILTER_FLAG_WAIT_KILLABLE_RECV: libc::c_long = 1 << 5;

const RESOLVE_NO_MAGICLINKS: u64 = 0x02;
const RESOLVE_BENEATH: u64 = 0x08;

const SYS_PIDFD_OPEN: libc::c_long = 434;
const SYS_PIDFD_GETFD: libc::c_long = 438;
const SYS_PIDFD_SEND_SIGNAL: libc::c_long = 424;
const SYS_OPENAT2: libc::c_long = 437;
const SYS_FCHMODAT2: i32 = 452;
#[cfg(target_arch = "x86_64")]
const SYS_CHMOD: i32 = 90;

const AT_SYMLINK_NOFOLLOW: u64 = 0x100;
const AT_EMPTY_PATH: u64 = 0x1000;

// ------------------------------------------------------------------------------------------------ the policy

/// What one run's supervisor decides. Each flag matches the routing the run's filter was built with
/// (`seccomp::Supervised`): a call that was not routed never arrives here, and one that arrives unexpectedly is refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Policy {
  pub signals: bool,
  pub chmod: bool,
  pub network: bool,
}

impl Policy {
  pub fn any(&self) -> bool {
    self.signals || self.chmod || self.network
  }
}

/// The run's side of the hand-over: the end of the socket pair the child sends its listener on. Moved into the
/// `pre_exec` closure; dropping it (with the command) lets the supervisor thread end.
pub struct Prepared {
  child_end: OwnedFd,
}

impl Prepared {
  pub fn child_fd(&self) -> RawFd {
    self.child_end.as_raw_fd()
  }
}

struct Context {
  policy: Policy,
  /// The workspace, held open: the run's writable root, and the only place a supervised chmod may land.
  workspace: OwnedFd,
  /// Its canonical path, to name a resolved file relative to it.
  workspace_path: Vec<u8>,
  #[cfg(test)]
  crash_at_first: bool,
  #[cfg(test)]
  stats: Option<std::sync::Arc<Stats>>,
}

/// Start the supervisor thread for one sandboxed command and return what the child needs to hand its listener over.
/// `Err` when the socket pair, the workspace handle or the thread cannot be made; the caller then refuses the run.
pub fn prepare(workspace: &Path, policy: Policy) -> io::Result<Prepared> {
  let canon = std::fs::canonicalize(workspace)?;
  let c = CString::new(canon.as_os_str().as_bytes()).map_err(|_| io::Error::from_raw_os_error(libc::EINVAL))?;
  // SAFETY: open reads a NUL-terminated path that outlives the call and returns a new fd or -1.
  let ws = unsafe { libc::open(c.as_ptr(), libc::O_PATH | libc::O_DIRECTORY | libc::O_CLOEXEC) };
  if ws < 0 {
    return Err(io::Error::last_os_error());
  }
  // SAFETY: just opened, owned by nothing else.
  let workspace_fd = unsafe { OwnedFd::from_raw_fd(ws) };
  let mut fds = [0 as RawFd; 2];
  // SAFETY: socketpair writes two fds into the stack array. CLOEXEC on both: no other child of the app may carry them
  // past exec, and the run's own end closes when it executes the learner's program.
  if unsafe { libc::socketpair(libc::AF_UNIX, libc::SOCK_SEQPACKET | libc::SOCK_CLOEXEC, 0, fds.as_mut_ptr()) } < 0 {
    return Err(io::Error::last_os_error());
  }
  // SAFETY: both were just created and are owned by nothing else.
  let (app_end, child_end) = unsafe { (OwnedFd::from_raw_fd(fds[0]), OwnedFd::from_raw_fd(fds[1])) };
  let ctx = Context {
    policy,
    workspace: workspace_fd,
    workspace_path: canon.as_os_str().as_bytes().to_vec(),
    #[cfg(test)]
    crash_at_first: CRASH_AT_FIRST.with(|c| c.get()),
    #[cfg(test)]
    stats: STATS.with(|s| s.borrow().clone()),
  };
  std::thread::Builder::new().name("jm-supervisor".into()).spawn(move || serve(app_end, ctx))?;
  Ok(Prepared { child_end })
}

#[cfg(test)]
thread_local! {
  /// Test-only: the next supervisor prepared on this thread panics on its first notification, standing in for a
  /// supervisor that dies, so the tests can prove the run fails closed.
  pub(crate) static CRASH_AT_FIRST: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
  /// Test-only: what the next supervisor prepared on this thread answered, so a test can tell the supervisor's
  /// refusals from Landlock's (both are EPERM).
  pub(crate) static STATS: std::cell::RefCell<Option<std::sync::Arc<Stats>>> = const { std::cell::RefCell::new(None) };
}

/// Test-only counts of one supervisor's answers.
#[cfg(test)]
#[derive(Default, Debug)]
pub(crate) struct Stats {
  pub notified: std::sync::atomic::AtomicU64,
  pub refused: std::sync::atomic::AtomicU64,
  pub emulated: std::sync::atomic::AtomicU64,
  pub continued: std::sync::atomic::AtomicU64,
}

// ------------------------------------------------------------------------------------------------ in the child

/// Install `prog` with a listener and pass the listener to the supervisor over `sock`, with the run's pid (its group
/// id, `process_group(0)`). Then close the listener: the learner's program must never hold it.
///
/// # Safety
/// Call only in the forked child before exec, with `PR_SET_NO_NEW_PRIVS` set, `prog` whole 8-byte instructions kept
/// alive for the call and `sock` the child end from `prepare`. Async-signal-safe: system calls on stack values only.
pub unsafe fn install_and_hand_over(prog: &[u8], sock: RawFd) -> io::Result<()> {
  let fprog = libc::sock_fprog { len: (prog.len() / 8) as u16, filter: prog.as_ptr() as *mut _ };
  let mut listener = libc::syscall(
    libc::SYS_seccomp,
    SECCOMP_SET_MODE_FILTER,
    SECCOMP_FILTER_FLAG_NEW_LISTENER | SECCOMP_FILTER_FLAG_WAIT_KILLABLE_RECV,
    &fprog as *const libc::sock_fprog,
  );
  if listener < 0 && *libc::__errno_location() == libc::EINVAL {
    // A kernel before 5.19 has no WAIT_KILLABLE_RECV; the listener alone is still sound (see `answer`).
    listener = libc::syscall(libc::SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_NEW_LISTENER, &fprog as *const libc::sock_fprog);
  }
  if listener < 0 {
    return Err(io::Error::last_os_error());
  }
  let listener = listener as RawFd;
  let pid = libc::getpid();
  let pgid = libc::getpgid(0);
  let mut rec = [0u8; 8];
  rec[0..4].copy_from_slice(&pid.to_ne_bytes());
  rec[4..8].copy_from_slice(&pgid.to_ne_bytes());
  let mut iov = libc::iovec { iov_base: rec.as_mut_ptr() as *mut libc::c_void, iov_len: rec.len() };
  let mut msg: libc::msghdr = std::mem::zeroed();
  msg.msg_iov = &mut iov;
  msg.msg_iovlen = 1;
  let mut control = [0u64; 4];
  msg.msg_control = control.as_mut_ptr() as *mut libc::c_void;
  msg.msg_controllen = libc::CMSG_SPACE(std::mem::size_of::<RawFd>() as u32) as _;
  let cmsg = libc::CMSG_FIRSTHDR(&msg);
  (*cmsg).cmsg_level = libc::SOL_SOCKET;
  (*cmsg).cmsg_type = libc::SCM_RIGHTS;
  (*cmsg).cmsg_len = libc::CMSG_LEN(std::mem::size_of::<RawFd>() as u32) as _;
  std::ptr::write_unaligned(libc::CMSG_DATA(cmsg) as *mut RawFd, listener);
  let sent = libc::sendmsg(sock, &msg, libc::MSG_NOSIGNAL) == rec.len() as isize;
  libc::close(listener);
  if !sent {
    // Nobody would answer the routed calls (they would all fail with ENOSYS); refuse the run instead.
    return Err(io::Error::from_raw_os_error(libc::EPERM));
  }
  Ok(())
}

// ------------------------------------------------------------------------------------------------ the thread

/// One run this thread answers for.
struct Run {
  listener: OwnedFd,
  pgid: i32,
  /// The run's first process, pinned, so the group is killed only while its id is still the run's.
  leader: Option<OwnedFd>,
  /// Every process of the run has gone (POLLHUP): nothing left to kill.
  finished: bool,
}

impl Drop for Run {
  /// Fail closed: a run whose supervisor stops answering for it while it still runs is ended, by group, before its
  /// listener closes. The leader's pidfd proves the group id is still the run's (the leader, or its unreaped zombie,
  /// holds it).
  fn drop(&mut self) {
    if self.finished || self.pgid <= 1 {
      return;
    }
    if let Some(leader) = &self.leader {
      if pidfd_signal(leader.as_raw_fd(), 0) == 0 {
        // SAFETY: integers only; the group id is the run's, its leader is alive or an unreaped zombie.
        unsafe { libc::kill(-self.pgid, libc::SIGKILL) };
      }
    }
  }
}

fn serve(sock: OwnedFd, ctx: Context) {
  let mut sock = Some(sock);
  let mut runs: Vec<Run> = Vec::new();
  #[cfg(test)]
  let crash = ctx.crash_at_first;
  loop {
    if sock.is_none() && runs.is_empty() {
      return;
    }
    let mut pfds: Vec<libc::pollfd> = Vec::with_capacity(runs.len() + 1);
    if let Some(s) = &sock {
      pfds.push(libc::pollfd { fd: s.as_raw_fd(), events: libc::POLLIN, revents: 0 });
    }
    for r in &runs {
      pfds.push(libc::pollfd { fd: r.listener.as_raw_fd(), events: libc::POLLIN, revents: 0 });
    }
    // SAFETY: poll reads and writes the `pfds` vector it is given, sized exactly.
    let n = unsafe { libc::poll(pfds.as_mut_ptr(), pfds.len() as libc::nfds_t, -1) };
    if n < 0 {
      if io::Error::last_os_error().raw_os_error() == Some(libc::EINTR) {
        continue;
      }
      return; // runs drop here: each still running is killed
    }
    let mut at = 0;
    if sock.is_some() {
      let rev = pfds[0].revents;
      at = 1;
      if rev & libc::POLLIN != 0 {
        match receive_run(sock.as_ref().unwrap().as_raw_fd()) {
          Received::Run(run) => runs.push(run),
          Received::Closed => sock = None,
          Received::Nothing => {}
        }
      } else if rev & (libc::POLLHUP | libc::POLLERR | libc::POLLNVAL) != 0 {
        sock = None;
      }
    }
    let mut done = Vec::new();
    for (i, p) in pfds[at..].iter().enumerate() {
      if p.revents & libc::POLLIN != 0 {
        #[cfg(test)]
        if crash {
          panic!("the supervisor's test hook: die at the first notification");
        }
        answer(&ctx, &runs[i]);
      } else if p.revents & (libc::POLLHUP | libc::POLLERR | libc::POLLNVAL) != 0 {
        runs[i].finished = true;
        done.push(i);
      }
    }
    for i in done.into_iter().rev() {
      runs.remove(i);
    }
  }
}

enum Received {
  Run(Run),
  Closed,
  Nothing,
}

fn receive_run(sock: RawFd) -> Received {
  let mut rec = [0u8; 8];
  let mut control = [0u64; 8];
  // SAFETY: recvmsg fills the stack buffers the msghdr points at, sized by the msghdr. MSG_CMSG_CLOEXEC: the listener
  // must never be inherited by another child of the app, which could then answer this run's calls.
  let (n, passed) = unsafe {
    let mut iov = libc::iovec { iov_base: rec.as_mut_ptr() as *mut libc::c_void, iov_len: rec.len() };
    let mut msg: libc::msghdr = std::mem::zeroed();
    msg.msg_iov = &mut iov;
    msg.msg_iovlen = 1;
    msg.msg_control = control.as_mut_ptr() as *mut libc::c_void;
    msg.msg_controllen = std::mem::size_of_val(&control) as _;
    let n = libc::recvmsg(sock, &mut msg, libc::MSG_CMSG_CLOEXEC);
    let mut passed: Vec<OwnedFd> = Vec::new();
    if n > 0 {
      let mut cmsg = libc::CMSG_FIRSTHDR(&msg);
      while !cmsg.is_null() {
        if (*cmsg).cmsg_level == libc::SOL_SOCKET && (*cmsg).cmsg_type == libc::SCM_RIGHTS {
          let count = ((*cmsg).cmsg_len as usize - libc::CMSG_LEN(0) as usize) / std::mem::size_of::<RawFd>();
          for k in 0..count {
            let fd = std::ptr::read_unaligned((libc::CMSG_DATA(cmsg) as *const RawFd).add(k));
            passed.push(OwnedFd::from_raw_fd(fd));
          }
        }
        cmsg = libc::CMSG_NXTHDR(&msg, cmsg);
      }
    }
    (n, passed)
  };
  if n == 0 {
    return Received::Closed;
  }
  if n != 8 || passed.len() != 1 {
    return Received::Nothing;
  }
  let pid = i32::from_ne_bytes([rec[0], rec[1], rec[2], rec[3]]);
  let pgid = i32::from_ne_bytes([rec[4], rec[5], rec[6], rec[7]]);
  let leader = pidfd_open(pid).ok();
  Received::Run(Run { listener: passed.into_iter().next().unwrap(), pgid, leader, finished: false })
}

/// How a notification is answered.
#[derive(Debug, PartialEq, Eq)]
enum Verdict {
  /// Let the kernel run the call as the caller made it. Only where the registers alone make that safe.
  Continue,
  /// The call's result: a value, or a negative errno.
  Return(i64),
  /// The caller is gone (the notification is no longer valid); nothing to answer.
  Gone,
  /// Another thread answers it (a blocking connect, which must not hold up this run's other calls).
  Deferred,
}

fn err(e: i32) -> Verdict {
  Verdict::Return(-(e as i64))
}

fn answer(ctx: &Context, run: &Run) {
  let fd = run.listener.as_raw_fd();
  // SAFETY: the kernel requires a zeroed buffer of exactly this struct and fills it.
  let mut req: SeccompNotif = unsafe { std::mem::zeroed() };
  // SAFETY: RECV writes one seccomp_notif into `req`.
  if unsafe { libc::ioctl(fd, SECCOMP_IOCTL_NOTIF_RECV, &mut req as *mut SeccompNotif) } < 0 {
    return; // ENOENT: the caller was interrupted or died before we read it; EINTR: poll again
  }
  let verdict = decide(ctx, run, &req);
  #[cfg(test)]
  if let Some(st) = &ctx.stats {
    use std::sync::atomic::Ordering::Relaxed;
    st.notified.fetch_add(1, Relaxed);
    match verdict {
      Verdict::Return(v) if v == -(libc::EPERM as i64) || v == -(libc::EACCES as i64) => st.refused.fetch_add(1, Relaxed),
      Verdict::Return(_) => st.emulated.fetch_add(1, Relaxed),
      Verdict::Continue => st.continued.fetch_add(1, Relaxed),
      Verdict::Gone | Verdict::Deferred => 0,
    };
  }
  let mut resp = SeccompNotifResp { id: req.id, val: 0, error: 0, flags: 0 };
  match verdict {
    Verdict::Gone | Verdict::Deferred => return,
    Verdict::Continue => resp.flags = SECCOMP_USER_NOTIF_FLAG_CONTINUE,
    Verdict::Return(v) if v < 0 => resp.error = v as i32,
    Verdict::Return(v) => resp.val = v,
  }
  // SAFETY: SEND reads one seccomp_notif_resp from `resp`. ENOENT (the caller is gone) needs no handling.
  unsafe { libc::ioctl(fd, SECCOMP_IOCTL_NOTIF_SEND, &resp as *const SeccompNotifResp) };
}

/// Whether the notification `id` is still pending: the caller still waits in the call, so the pid it was read under
/// is still the caller's and anything read about that pid since the notification arrived was read about the caller.
fn id_valid(listener: RawFd, id: u64) -> bool {
  // SAFETY: ID_VALID reads one u64 from the pointer it is given.
  let r = unsafe { libc::ioctl(listener, SECCOMP_IOCTL_NOTIF_ID_VALID, &id as *const u64) };
  if r == 0 {
    return true;
  }
  if io::Error::last_os_error().raw_os_error() == Some(libc::ENOTTY) {
    // SAFETY: as above, the pre-5.11 number.
    return unsafe { libc::ioctl(listener, SECCOMP_IOCTL_NOTIF_ID_VALID_OLD, &id as *const u64) } == 0;
  }
  false
}

fn decide(ctx: &Context, run: &Run, req: &SeccompNotif) -> Verdict {
  let nr = req.data.nr as libc::c_long;
  let a = req.data.args;
  let tid = req.pid as i32;
  let valid = || id_valid(run.listener.as_raw_fd(), req.id);
  if tid <= 0 {
    return err(libc::EPERM);
  }
  if ctx.policy.signals {
    let sig = a[1] as i32;
    match nr {
      libc::SYS_kill => return kill(run, tid, a[0] as i32, sig, &valid),
      libc::SYS_tkill => return tkill(run, tid, a[0] as i32, sig, &valid),
      libc::SYS_tgkill => return tgkill(run, tid, a[0] as i32, a[1] as i32, a[2] as i32, None, &valid),
      libc::SYS_rt_sigqueueinfo => return sigqueue(run, tid, a[0] as i32, sig, a[2], &valid),
      libc::SYS_rt_tgsigqueueinfo => return tgkill(run, tid, a[0] as i32, a[1] as i32, a[2] as i32, Some(a[3]), &valid),
      _ => {}
    }
  }
  if ctx.policy.chmod {
    #[cfg(target_arch = "x86_64")]
    if nr == SYS_CHMOD as libc::c_long {
      return chmod(ctx, tid, libc::AT_FDCWD, a[0], a[1] as u32, 0, &valid);
    }
    if nr == libc::SYS_fchmodat {
      return chmod(ctx, tid, a[0] as i32, a[1], a[2] as u32, 0, &valid);
    }
    if nr == SYS_FCHMODAT2 as libc::c_long {
      return chmod(ctx, tid, a[0] as i32, a[1], a[2] as u32, a[3], &valid);
    }
    if nr == libc::SYS_fchmod {
      return by_descriptor(ctx, tid, a[0] as i32, FdChange::Mode(a[1] as u32), &valid);
    }
    if nr == libc::SYS_fchown {
      return by_descriptor(ctx, tid, a[0] as i32, FdChange::Owner(a[1] as u32, a[2] as u32), &valid);
    }
    if nr == libc::SYS_utimensat {
      return utimens(ctx, tid, a[0] as i32, a[1], a[2], a[3], &valid);
    }
  }
  if ctx.policy.network {
    if nr == libc::SYS_bind {
      return bind(tid, a[0] as i32, a[1], a[2] as usize, &valid);
    }
    if nr == libc::SYS_listen {
      return listen(tid, a[0] as i32, a[1] as i32, &valid);
    }
    if nr == libc::SYS_connect {
      return connect(run, tid, a[0] as i32, a[1], a[2] as usize, req.id, &valid);
    }
  }
  // Routed by a filter this policy does not match: refused, never allowed.
  err(libc::EPERM)
}

fn last_errno() -> i32 {
  io::Error::last_os_error().raw_os_error().unwrap_or(libc::EPERM)
}

// ------------------------------------------------------------------------------------------------ processes

/// The thread group (process) `tid` belongs to, from `/proc/<tid>/status`.
fn tgid_of(tid: i32) -> Option<i32> {
  let status = std::fs::read_to_string(format!("/proc/{tid}/status")).ok()?;
  status.lines().find_map(|l| l.strip_prefix("Tgid:")).and_then(|v| v.trim().parse().ok())
}

fn pidfd_open(pid: i32) -> io::Result<OwnedFd> {
  // SAFETY: integers only; returns a new fd or -1.
  let fd = unsafe { libc::syscall(SYS_PIDFD_OPEN, pid as libc::c_long, 0 as libc::c_long) };
  if fd < 0 {
    return Err(io::Error::last_os_error());
  }
  // SAFETY: a new fd owned by nothing else (pidfd_open sets CLOEXEC).
  Ok(unsafe { OwnedFd::from_raw_fd(fd as RawFd) })
}

/// `pidfd_send_signal(pidfd, sig, NULL, 0)`: 0, or the errno.
fn pidfd_signal(pidfd: RawFd, sig: i32) -> i32 {
  // SAFETY: integers and a null siginfo.
  let r = unsafe { libc::syscall(SYS_PIDFD_SEND_SIGNAL, pidfd as libc::c_long, sig as libc::c_long, std::ptr::null::<u8>(), 0 as libc::c_long) };
  if r == 0 { 0 } else { last_errno() }
}

/// Pin the process `pid` belongs to and read its process group, race-free: the pidfd fixes WHICH process, and the
/// liveness check after the read proves the number still named it while the group was read (a pid is handed out
/// again only once its process has been reaped). `Err(errno)` when there is no such process.
fn pin(pid: i32) -> Result<(OwnedFd, i32), i32> {
  if pid <= 0 {
    return Err(libc::ESRCH);
  }
  let tgid = tgid_of(pid).ok_or(libc::ESRCH)?;
  let pidfd = pidfd_open(tgid).map_err(|_| libc::ESRCH)?;
  // SAFETY: integer only.
  let pgid = unsafe { libc::getpgid(tgid) };
  if pgid < 0 {
    return Err(libc::ESRCH);
  }
  if pid != tgid && tgid_of(pid) != Some(tgid) {
    return Err(libc::ESRCH);
  }
  if pidfd_signal(pidfd.as_raw_fd(), 0) != 0 {
    return Err(libc::ESRCH);
  }
  Ok((pidfd, pgid))
}

/// Pin `pid` and refuse it unless it is one of the run's processes (its group). The caller must still be waiting
/// (`valid`) for anything read about it to count.
fn pin_in_run(run: &Run, pid: i32) -> Result<OwnedFd, i32> {
  let (pidfd, pgid) = pin(pid)?;
  if pgid != run.pgid || run.pgid <= 1 {
    return Err(libc::EPERM);
  }
  Ok(pidfd)
}

fn kill(run: &Run, tid: i32, pid: i32, sig: i32, valid: &dyn Fn() -> bool) -> Verdict {
  if pid == 0 {
    return Verdict::Continue; // the caller's own group (the filter lets it through before it gets here)
  }
  if pid == -1 {
    return err(libc::EPERM);
  }
  if pid < 0 {
    // A group: only the run's own. The caller is a member and cannot leave it, so the id cannot change hands while it
    // waits here, and CONTINUE is safe.
    return if pid.checked_neg() == Some(run.pgid) && run.pgid > 1 { Verdict::Continue } else { err(libc::EPERM) };
  }
  let Some(caller) = tgid_of(tid) else { return Verdict::Gone };
  if !valid() {
    return Verdict::Gone;
  }
  if pid == caller {
    return Verdict::Continue; // itself: alive while it waits, so its pid cannot change hands
  }
  let pidfd = match pin_in_run(run, pid) {
    Ok(p) => p,
    Err(e) => return err(e),
  };
  if !valid() {
    return Verdict::Gone;
  }
  match pidfd_signal(pidfd.as_raw_fd(), sig) {
    0 => Verdict::Return(0),
    e => err(e),
  }
}

fn tkill(run: &Run, tid: i32, target: i32, sig: i32, valid: &dyn Fn() -> bool) -> Verdict {
  if target <= 0 || target == tid {
    return Verdict::Continue; // the kernel refuses a non-positive id; a thread may signal itself
  }
  // tkill names a thread with no process, so the kernel would not notice the number changing hands: the supervisor
  // sends it as tgkill instead, naming the process the thread was found in, which the kernel checks at delivery.
  let Some(tgid) = tgid_of(target) else { return err(libc::ESRCH) };
  let Some(caller) = tgid_of(tid) else { return Verdict::Gone };
  if !valid() {
    return Verdict::Gone;
  }
  let _pinned = if tgid == caller {
    None
  } else {
    match pin_in_run(run, tgid) {
      Ok(p) => Some(p),
      Err(e) => return err(e),
    }
  };
  if !valid() {
    return Verdict::Gone;
  }
  // SAFETY: integers only.
  let r = unsafe { libc::syscall(libc::SYS_tgkill, tgid as libc::c_long, target as libc::c_long, sig as libc::c_long) };
  if r == 0 { Verdict::Return(0) } else { err(last_errno()) }
}

/// `tgkill`, and `rt_tgsigqueueinfo` when `info` is given. The kernel itself checks at delivery that the thread is
/// in the named thread group, so naming the caller's own group is safe to CONTINUE; another process of the run is
/// pinned and checked, then signalled by the supervisor.
fn tgkill(run: &Run, tid: i32, tgid: i32, target: i32, sig: i32, info: Option<u64>, valid: &dyn Fn() -> bool) -> Verdict {
  if tgid <= 0 || target <= 0 {
    return Verdict::Continue; // EINVAL from the kernel
  }
  let Some(caller) = tgid_of(tid) else { return Verdict::Gone };
  if !valid() {
    return Verdict::Gone;
  }
  if tgid == caller {
    return Verdict::Continue;
  }
  let siginfo = match info {
    Some(ptr) => match read_mem(tid, ptr, std::mem::size_of::<libc::siginfo_t>()) {
      Ok(b) => Some(b),
      Err(e) => return err(e),
    },
    None => None,
  };
  let pidfd = match pin_in_run(run, tgid) {
    Ok(p) => p,
    Err(e) => return err(e),
  };
  if !valid() {
    return Verdict::Gone;
  }
  // The target is a run process (pinned above and alive after its group was read); the kernel checks the thread.
  let _hold = pidfd;
  // SAFETY: integers, and for the queued form a siginfo-sized buffer the supervisor owns.
  let r = unsafe {
    match &siginfo {
      None => libc::syscall(libc::SYS_tgkill, tgid as libc::c_long, target as libc::c_long, sig as libc::c_long),
      Some(b) => libc::syscall(libc::SYS_rt_tgsigqueueinfo, tgid as libc::c_long, target as libc::c_long, sig as libc::c_long, b.as_ptr()),
    }
  };
  if r == 0 { Verdict::Return(0) } else { err(last_errno()) }
}

fn sigqueue(run: &Run, tid: i32, pid: i32, sig: i32, info: u64, valid: &dyn Fn() -> bool) -> Verdict {
  if pid <= 0 {
    return if pid == -1 { err(libc::EPERM) } else { Verdict::Continue }; // ESRCH from the kernel
  }
  let Some(caller) = tgid_of(tid) else { return Verdict::Gone };
  if !valid() {
    return Verdict::Gone;
  }
  if pid == caller {
    return Verdict::Continue;
  }
  let siginfo = match read_mem(tid, info, std::mem::size_of::<libc::siginfo_t>()) {
    Ok(b) => b,
    Err(e) => return err(e),
  };
  let pidfd = match pin_in_run(run, pid) {
    Ok(p) => p,
    Err(e) => return err(e),
  };
  if !valid() {
    return Verdict::Gone;
  }
  // SAFETY: integers and the supervisor's own siginfo copy. The kernel applies the same rule as for the learner's own
  // call: a sender may not forge a kernel si_code for another process.
  let r = unsafe { libc::syscall(SYS_PIDFD_SEND_SIGNAL, pidfd.as_raw_fd() as libc::c_long, sig as libc::c_long, siginfo.as_ptr(), 0 as libc::c_long) };
  if r == 0 { Verdict::Return(0) } else { err(last_errno()) }
}

// ------------------------------------------------------------------------------------------------ memory

/// Read `len` bytes of the caller's memory at `addr`. Needs the same access as ptrace (the app is the run's ancestor).
fn read_mem(tid: i32, addr: u64, len: usize) -> Result<Vec<u8>, i32> {
  let mut buf = vec![0u8; len];
  if len == 0 {
    return Ok(buf);
  }
  let local = libc::iovec { iov_base: buf.as_mut_ptr() as *mut libc::c_void, iov_len: len };
  let remote = libc::iovec { iov_base: addr as *mut libc::c_void, iov_len: len };
  // SAFETY: the local iovec covers `buf` exactly; the remote one is only read by the kernel, in the other process.
  let n = unsafe { libc::process_vm_readv(tid, &local, 1, &remote, 1, 0) };
  if n < 0 {
    return Err(match last_errno() {
      libc::EFAULT => libc::EFAULT,
      _ => libc::EPERM,
    });
  }
  if n as usize != len {
    return Err(libc::EFAULT);
  }
  Ok(buf)
}

/// Read a NUL-terminated path (at most PATH_MAX bytes) from the caller, a page at a time so a short string at the end
/// of a mapping does not fault.
fn read_path(tid: i32, addr: u64) -> Result<Vec<u8>, i32> {
  const PATH_MAX: usize = 4096;
  let mut out = Vec::new();
  let mut at = addr;
  loop {
    let to_page = 4096 - (at % 4096) as usize;
    let want = to_page.min(PATH_MAX + 1 - out.len());
    let chunk = read_mem(tid, at, want)?;
    if let Some(z) = chunk.iter().position(|b| *b == 0) {
      out.extend_from_slice(&chunk[..z]);
      return Ok(out);
    }
    out.extend_from_slice(&chunk);
    if out.len() > PATH_MAX - 1 {
      return Err(libc::ENAMETOOLONG);
    }
    at += want as u64;
  }
}

/// Whether this host lets the app read a child's memory and take its descriptors (ptrace-level access to its own
/// descendants). Yama's `ptrace_scope` 2 or 3, or another LSM, can forbid it; the chmod and bind routes need it, so
/// without it they are not routed (and that is logged), rather than refusing every chmod and every server.
pub fn memory_access_available() -> bool {
  static OK: OnceLock<bool> = OnceLock::new();
  *OK.get_or_init(|| {
    let ok = probe_memory_access();
    if !ok {
      log::warn!(
        "This host does not let Journeyman read its own sandboxed processes (Yama ptrace_scope >= 2 or another \
         security module), so chmod outside the workspace and non-loopback binds are not supervised."
      );
    }
    ok
  })
}

static PROBE_WORD: u64 = 0x6a6d_7375_7065_7276;

fn probe_memory_access() -> bool {
  let mut fds = [0 as RawFd; 2];
  // SAFETY: pipe2 writes two fds.
  if unsafe { libc::pipe2(fds.as_mut_ptr(), libc::O_CLOEXEC) } < 0 {
    return false;
  }
  // SAFETY: fork; the child only blocks in read on the pipe and then _exits (async-signal-safe), so the threads of
  // the app it was forked from do not matter.
  let pid = unsafe { libc::fork() };
  if pid < 0 {
    // SAFETY: closing the two fds we created.
    unsafe {
      libc::close(fds[0]);
      libc::close(fds[1]);
    }
    return false;
  }
  if pid == 0 {
    // SAFETY: in the child: one read and _exit.
    unsafe {
      libc::close(fds[1]);
      let mut b = [0u8; 1];
      libc::read(fds[0], b.as_mut_ptr() as *mut libc::c_void, 1);
      libc::_exit(0);
    }
  }
  let word = read_mem(pid, &PROBE_WORD as *const u64 as u64, 8).ok().map(|b| u64::from_ne_bytes(b.try_into().unwrap()));
  let getfd = pidfd_open(pid).ok().and_then(|pfd| take_fd(pfd.as_raw_fd(), fds[0]).ok()).is_some();
  // SAFETY: closing our ends releases the child (EOF), then we reap it.
  unsafe {
    libc::close(fds[1]);
    libc::close(fds[0]);
    let mut status = 0;
    libc::waitpid(pid, &mut status, 0);
  }
  word == Some(PROBE_WORD) && getfd
}

/// `pidfd_getfd`: a copy of the process's descriptor `fd`, in the supervisor (CLOEXEC).
fn take_fd(pidfd: RawFd, fd: i32) -> io::Result<OwnedFd> {
  // SAFETY: integers only; returns a new fd or -1.
  let r = unsafe { libc::syscall(SYS_PIDFD_GETFD, pidfd as libc::c_long, fd as libc::c_long, 0 as libc::c_long) };
  if r < 0 {
    return Err(io::Error::last_os_error());
  }
  // SAFETY: a new fd owned by nothing else.
  Ok(unsafe { OwnedFd::from_raw_fd(r as RawFd) })
}

// ------------------------------------------------------------------------------------------------ chmod

fn open_path(dirfd: RawFd, path: &[u8], flags: i32, resolve: u64) -> Result<OwnedFd, i32> {
  let c = CString::new(path).map_err(|_| libc::EINVAL)?;
  let how = OpenHow { flags: (flags | libc::O_PATH | libc::O_CLOEXEC) as u64, mode: 0, resolve };
  // SAFETY: openat2 reads the path and the open_how struct, both live for the call; returns a new fd or -1.
  let fd = unsafe {
    libc::syscall(SYS_OPENAT2, dirfd as libc::c_long, c.as_ptr(), &how as *const OpenHow, std::mem::size_of::<OpenHow>())
  };
  if fd < 0 {
    return Err(last_errno());
  }
  // SAFETY: a new fd owned by nothing else.
  Ok(unsafe { OwnedFd::from_raw_fd(fd as RawFd) })
}

fn fstat(fd: RawFd) -> Option<libc::stat> {
  // SAFETY: fstat fills one zeroed stack struct.
  let mut st: libc::stat = unsafe { std::mem::zeroed() };
  (unsafe { libc::fstat(fd, &mut st) } == 0).then_some(st)
}

/// The caller's `/proc/self` and `/proc/thread-self` named for the caller, not for the supervisor that resolves them
/// (the C library's `lchmod` fallback chmods `/proc/self/fd/N`).
fn caller_proc_path(path: &[u8], tgid: i32, tid: i32) -> Vec<u8> {
  for (prefix, to) in [(&b"/proc/self"[..], format!("/proc/{tgid}")), (&b"/proc/thread-self"[..], format!("/proc/{tgid}/task/{tid}"))] {
    if let Some(rest) = path.strip_prefix(prefix) {
      if rest.is_empty() || rest[0] == b'/' {
        let mut out = to.into_bytes();
        out.extend_from_slice(rest);
        return out;
      }
    }
  }
  path.to_vec()
}

/// Whether `target` (an `O_PATH` handle to the very file the call would change) lies inside the workspace: its own
/// path, made relative to the workspace and resolved again from the workspace handle with `RESOLVE_BENEATH`, must
/// reach the same file. A name the learner renames meanwhile can only make the check fail, never pass for a file
/// outside: a run cannot move anything into or out of the workspace (Landlock).
fn inside_workspace(ctx: &Context, target: &OwnedFd) -> bool {
  let Ok(name) = std::fs::read_link(format!("/proc/self/fd/{}", target.as_raw_fd())) else { return false };
  let name = name.as_os_str().as_bytes();
  let Some(rest) = name.strip_prefix(&ctx.workspace_path[..]) else { return false };
  let rel: &[u8] = match rest {
    [] | [b'/'] => b".",
    [b'/', tail @ ..] => tail,
    _ => return false, // a sibling whose name merely starts with the workspace's
  };
  let Ok(again) = open_path(ctx.workspace.as_raw_fd(), rel, libc::O_NOFOLLOW, RESOLVE_BENEATH | RESOLVE_NO_MAGICLINKS) else {
    return false;
  };
  match (fstat(target.as_raw_fd()), fstat(again.as_raw_fd())) {
    (Some(a), Some(b)) => a.st_dev == b.st_dev && a.st_ino == b.st_ino,
    _ => false,
  }
}

/// The file a path-based call names, resolved the way the kernel would resolve it for the caller (its working
/// directory or descriptor, `/proc/self` read as the caller's, a final symlink followed unless `AT_SYMLINK_NOFOLLOW`),
/// as an `O_PATH` handle on the very file, and only if that file is inside the workspace. `Err` is the answer to give.
fn caller_path_target(ctx: &Context, tid: i32, dirfd: i32, path_ptr: u64, flags: u64, valid: &dyn Fn() -> bool) -> Result<OwnedFd, Verdict> {
  if flags & !(AT_SYMLINK_NOFOLLOW | AT_EMPTY_PATH) != 0 {
    return Err(err(libc::EINVAL));
  }
  let path = read_path(tid, path_ptr).map_err(err)?;
  let Some(tgid) = tgid_of(tid) else { return Err(Verdict::Gone) };
  let path = caller_proc_path(&path, tgid, tid);
  // The directory a relative path (or an empty one with AT_EMPTY_PATH) starts from: the caller's working directory or
  // its descriptor, opened through /proc as the caller's.
  let needs_base = path.first() != Some(&b'/');
  let base = if !needs_base {
    None
  } else {
    if path.is_empty() && flags & AT_EMPTY_PATH == 0 {
      return Err(err(libc::ENOENT));
    }
    let at = if dirfd == libc::AT_FDCWD { format!("/proc/{tid}/cwd") } else { format!("/proc/{tid}/fd/{dirfd}") };
    match open_path(libc::AT_FDCWD, at.as_bytes(), 0, 0) {
      Ok(fd) => Some(fd),
      Err(libc::ENOENT) if dirfd != libc::AT_FDCWD => return Err(err(libc::EBADF)),
      Err(e) => return Err(err(e)),
    }
  };
  // Everything read so far (the path, the base) was the caller's only if it is still waiting.
  if !valid() {
    return Err(Verdict::Gone);
  }
  let nofollow = flags & AT_SYMLINK_NOFOLLOW != 0;
  let target = if path.is_empty() {
    base.expect("an empty path has a base")
  } else {
    let from = base.as_ref().map(|b| b.as_raw_fd()).unwrap_or(libc::AT_FDCWD);
    open_path(from, &path, if nofollow { libc::O_NOFOLLOW } else { 0 }, 0).map_err(err)?
  };
  // A /proc/<pid>/fd/N name is the caller's only while it waits.
  if !valid() {
    return Err(Verdict::Gone);
  }
  if !inside_workspace(ctx, &target) {
    return Err(err(libc::EPERM));
  }
  Ok(target)
}

fn is_symlink(fd: &OwnedFd) -> bool {
  fstat(fd.as_raw_fd()).is_some_and(|st| st.st_mode & libc::S_IFMT == libc::S_IFLNK)
}

fn chmod(ctx: &Context, tid: i32, dirfd: i32, path_ptr: u64, mode: u32, flags: u64, valid: &dyn Fn() -> bool) -> Verdict {
  let target = match caller_path_target(ctx, tid, dirfd, path_ptr, flags, valid) {
    Ok(t) => t,
    Err(v) => return v,
  };
  if flags & AT_SYMLINK_NOFOLLOW != 0 && is_symlink(&target) {
    return err(libc::EOPNOTSUPP); // what the kernel answers for a symlink's own mode
  }
  // Change the mode of the file the handle holds (through its magic link), not of whatever the name means now.
  let Ok(via) = CString::new(format!("/proc/self/fd/{}", target.as_raw_fd())) else { return err(libc::EINVAL) };
  // SAFETY: a NUL-terminated path live for the call.
  if unsafe { libc::fchmodat(libc::AT_FDCWD, via.as_ptr(), (mode & 0o7777) as libc::mode_t, 0) } == 0 {
    Verdict::Return(0)
  } else {
    err(last_errno())
  }
}

/// `utimensat` (and `futimens`, its form with no path): a file's access and modification times. Landlock has no right
/// for them, so a run could set the times of any file the user owns (measured: an outside file's mtime set to 1970).
/// Like chmod, the change is made only to a file inside the workspace, on the handle the check was made on, with the
/// times read once from the caller's memory. `shutil.copy2`, `copystat`, `touch` and archive extraction inside the
/// workspace still work.
fn utimens(ctx: &Context, tid: i32, dirfd: i32, path_ptr: u64, times_ptr: u64, flags: u64, valid: &dyn Fn() -> bool) -> Verdict {
  const TIMES_LEN: usize = 2 * std::mem::size_of::<libc::timespec>();
  let times = if times_ptr == 0 {
    None
  } else {
    match read_mem(tid, times_ptr, TIMES_LEN) {
      Ok(b) => Some(b),
      Err(e) => return err(e),
    }
  };
  let times_arg = times.as_ref().map(|b| b.as_ptr() as *const libc::timespec).unwrap_or(std::ptr::null());
  if path_ptr == 0 {
    // futimens: `dirfd` is the file. A descriptor that names no file in any directory has no outside to reach.
    if flags & !AT_SYMLINK_NOFOLLOW != 0 {
      return err(libc::EINVAL);
    }
    let file = match changeable_fd(ctx, tid, dirfd, valid) {
      Ok(f) => f,
      Err(v) => return v,
    };
    // SAFETY: the supervisor's copy of the caller's descriptor, a null path, and the times copied into our memory.
    let r = unsafe { libc::syscall(libc::SYS_utimensat, file.as_raw_fd() as libc::c_long, std::ptr::null::<libc::c_char>(), times_arg, 0 as libc::c_long) };
    return if r == 0 { Verdict::Return(0) } else { err(last_errno()) };
  }
  let target = match caller_path_target(ctx, tid, dirfd, path_ptr, flags, valid) {
    Ok(t) => t,
    Err(v) => return v,
  };
  let r = if is_symlink(&target) {
    // The link's own times (AT_SYMLINK_NOFOLLOW; a followed link was resolved above). Set through its directory,
    // opened beneath the workspace, without following: whatever that name holds by then is inside the workspace (a run
    // cannot link or move an outside file in), and a link swapped in meanwhile is changed itself, never its target.
    let Some((parent, name)) = workspace_parent(ctx, &target) else { return err(libc::EPERM) };
    let Ok(cname) = CString::new(name) else { return err(libc::EINVAL) };
    // SAFETY: a directory handle we hold, a NUL-terminated name and the copied times, live for the call.
    unsafe { libc::utimensat(parent.as_raw_fd(), cname.as_ptr(), times_arg, libc::AT_SYMLINK_NOFOLLOW) }
  } else {
    // The file the handle holds, through its magic link, not whatever the name means now.
    let Ok(via) = CString::new(format!("/proc/self/fd/{}", target.as_raw_fd())) else { return err(libc::EINVAL) };
    // SAFETY: a NUL-terminated path and the copied times, live for the call.
    unsafe { libc::utimensat(libc::AT_FDCWD, via.as_ptr(), times_arg, 0) }
  };
  if r == 0 { Verdict::Return(0) } else { err(last_errno()) }
}

/// The directory that holds `target` (inside the workspace), opened beneath the workspace handle, and the target's name
/// in it. `None` for the workspace itself or a file whose name cannot be read.
fn workspace_parent(ctx: &Context, target: &OwnedFd) -> Option<(OwnedFd, Vec<u8>)> {
  let name = std::fs::read_link(format!("/proc/self/fd/{}", target.as_raw_fd())).ok()?;
  let rest = name.as_os_str().as_bytes().strip_prefix(&ctx.workspace_path[..])?.strip_prefix(b"/")?.to_vec();
  let (dir, base) = match rest.iter().rposition(|b| *b == b'/') {
    Some(i) => (rest[..i].to_vec(), rest[i + 1..].to_vec()),
    None => (b".".to_vec(), rest),
  };
  if base.is_empty() {
    return None;
  }
  let parent = open_path(ctx.workspace.as_raw_fd(), &dir, libc::O_DIRECTORY, RESOLVE_BENEATH | RESOLVE_NO_MAGICLINKS).ok()?;
  Some((parent, base))
}

/// A descriptor the caller passed, taken with `pidfd_getfd` and confirmed to be the one its table names, that a change by
/// descriptor (`futimens`, `fchmod`, `fchown`) may be made through: it names a file inside the workspace, or no file in
/// any directory (a pipe, a socket, an anonymous inode, or a file with no links left, deleted or an O_TMPFILE not yet
/// linked), which has no outside to reach. The error is the verdict to give instead.
fn changeable_fd(ctx: &Context, tid: i32, fd: i32, valid: &dyn Fn() -> bool) -> Result<OwnedFd, Verdict> {
  let file = caller_fd(tid, fd).map_err(err)?;
  if !valid() {
    return Err(Verdict::Gone);
  }
  let named = std::fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd()))
    .map(|p| p.as_os_str().as_bytes().first() == Some(&b'/'))
    .unwrap_or(true);
  let unlinked = fstat(file.as_raw_fd()).is_some_and(|st| st.st_nlink == 0);
  if named && !unlinked && !inside_workspace(ctx, &file) {
    return Err(err(libc::EPERM));
  }
  Ok(file)
}

/// A change `fchmod` or `fchown` asks for.
enum FdChange {
  Mode(u32),
  Owner(u32, u32),
}

/// `fchmod` and `fchown`: a descriptor needs only to be readable for these, so a file the run may read but not write
/// (the pack's toolchain, its site-packages) was open to a mode change. The caller's descriptor is taken with
/// `pidfd_getfd`, confirmed to be the one its table names, and changed only when it names a file inside the workspace
/// (the same inode test as chmod by path). A descriptor that names no file in any directory (a pipe, a socket, an
/// anonymous inode, a file with no links left) has no outside to reach and is changed as asked.
fn by_descriptor(ctx: &Context, tid: i32, fd: i32, change: FdChange, valid: &dyn Fn() -> bool) -> Verdict {
  let file = match changeable_fd(ctx, tid, fd, valid) {
    Ok(f) => f,
    Err(v) => return v,
  };
  // SAFETY: integers only, on the supervisor's copy of the caller's descriptor (the same open file).
  let r = unsafe {
    match change {
      FdChange::Mode(mode) => libc::fchmod(file.as_raw_fd(), (mode & 0o7777) as libc::mode_t),
      FdChange::Owner(uid, gid) => libc::fchown(file.as_raw_fd(), uid as libc::uid_t, gid as libc::gid_t),
    }
  };
  if r == 0 { Verdict::Return(0) } else { err(last_errno()) }
}

// ------------------------------------------------------------------------------------------------ bind and listen

/// The caller's socket `fd`, taken into the supervisor (see `caller_fd`).
fn caller_socket(tid: i32, fd: i32) -> Result<OwnedFd, i32> {
  caller_fd(tid, fd)
}

/// The caller's descriptor `fd`, taken into the supervisor, and confirmed to be the same open file the caller's `fd`
/// names (a thread with its own descriptor table would otherwise be answered from the process's).
fn caller_fd(tid: i32, fd: i32) -> Result<OwnedFd, i32> {
  if fd < 0 {
    return Err(libc::EBADF);
  }
  let tgid = tgid_of(tid).ok_or(libc::ESRCH)?;
  let pidfd = pidfd_open(tgid).map_err(|_| libc::ESRCH)?;
  let sock = take_fd(pidfd.as_raw_fd(), fd).map_err(|e| e.raw_os_error().unwrap_or(libc::EBADF))?;
  let theirs = std::fs::metadata(format!("/proc/{tid}/fd/{fd}")).map_err(|_| libc::EBADF)?;
  let ours = fstat(sock.as_raw_fd()).ok_or(libc::EBADF)?;
  use std::os::unix::fs::MetadataExt;
  if theirs.ino() != ours.st_ino as u64 || theirs.dev() != ours.st_dev as u64 {
    return Err(libc::EPERM);
  }
  Ok(sock)
}

fn sockopt_int(fd: RawFd, level: i32, name: i32) -> Option<i32> {
  let mut v: libc::c_int = 0;
  let mut len = std::mem::size_of::<libc::c_int>() as libc::socklen_t;
  // SAFETY: getsockopt writes one int and its length.
  (unsafe { libc::getsockopt(fd, level, name, &mut v as *mut libc::c_int as *mut libc::c_void, &mut len) } == 0).then_some(v)
}

/// What a learner's bind address becomes: loopback stays, the wildcard becomes loopback (so `HTTPServer(("", port))`
/// and `python -m http.server` keep working and are reachable only from this computer), and any other address is
/// refused. The port must be a learner port. `v6only` says whether an IPv6 wildcard would have been IPv6-only; a
/// dual-stack one becomes IPv4 loopback, the address the app and the gates connect to.
pub(crate) fn loopback_address(family: i32, addr: &[u8], v6only: bool) -> Result<Vec<u8>, i32> {
  loopback_address_noting(family, addr, v6only).map(|(a, _)| a)
}

/// As `loopback_address`, also saying whether the address was the wildcard (and so was changed to loopback).
fn loopback_address_noting(family: i32, addr: &[u8], v6only: bool) -> Result<(Vec<u8>, bool), i32> {
  if addr.len() < 2 {
    return Err(libc::EINVAL);
  }
  let sa_family = u16::from_ne_bytes([addr[0], addr[1]]) as i32;
  if sa_family != family {
    return Err(libc::EAFNOSUPPORT);
  }
  let port_ok = |p: u16| super::sandbox::LOOPBACK_PORTS.contains(&p);
  match family {
    libc::AF_INET => {
      if addr.len() < 16 {
        return Err(libc::EINVAL);
      }
      let port = u16::from_be_bytes([addr[2], addr[3]]);
      let ip = [addr[4], addr[5], addr[6], addr[7]];
      let wild = ip == [0, 0, 0, 0];
      let ip = if wild {
        [127, 0, 0, 1]
      } else if ip[0] == 127 {
        ip
      } else {
        return Err(libc::EACCES);
      };
      if !port_ok(port) {
        return Err(libc::EACCES);
      }
      let mut out = vec![0u8; 16];
      out[0..2].copy_from_slice(&(libc::AF_INET as u16).to_ne_bytes());
      out[2..4].copy_from_slice(&port.to_be_bytes());
      out[4..8].copy_from_slice(&ip);
      Ok((out, wild))
    }
    libc::AF_INET6 => {
      if addr.len() < 24 {
        return Err(libc::EINVAL);
      }
      let port = u16::from_be_bytes([addr[2], addr[3]]);
      let mut ip = [0u8; 16];
      ip.copy_from_slice(&addr[8..24]);
      let loopback6 = { let mut l = [0u8; 16]; l[15] = 1; l };
      let mapped = |v4: [u8; 4]| { let mut m = [0u8; 16]; m[10] = 0xff; m[11] = 0xff; m[12..].copy_from_slice(&v4); m };
      let is_mapped = ip[..10].iter().all(|b| *b == 0) && ip[10] == 0xff && ip[11] == 0xff;
      let wild = ip == [0u8; 16] || (is_mapped && ip[12..] == [0, 0, 0, 0]);
      let ip = if ip == [0u8; 16] {
        if v6only { loopback6 } else { mapped([127, 0, 0, 1]) }
      } else if ip == loopback6 {
        ip
      } else if is_mapped && ip[12..] == [0, 0, 0, 0] {
        mapped([127, 0, 0, 1])
      } else if is_mapped && ip[12] == 127 {
        ip
      } else {
        return Err(libc::EACCES);
      };
      if !port_ok(port) {
        return Err(libc::EACCES);
      }
      let mut out = vec![0u8; 28];
      out[0..2].copy_from_slice(&(libc::AF_INET6 as u16).to_ne_bytes());
      out[2..4].copy_from_slice(&port.to_be_bytes());
      out[8..24].copy_from_slice(&ip); // flowinfo and scope id stay zero
      Ok((out, wild))
    }
    _ => Err(libc::EACCES),
  }
}

/// The caller's socket and the address it passed to `bind` or `connect`: the address read once into our memory, the
/// socket taken with `pidfd_getfd`, and the socket's family, which must be internet. Only connected unix pairs exist in
/// a serve run. They need no connect, and a bind would create a socket file the supervisor, not Landlock, would be
/// deciding about, so a unix socket is refused. The error is the verdict to give instead.
fn socket_and_address(
  tid: i32,
  fd: i32,
  addr_ptr: u64,
  len: usize,
  valid: &dyn Fn() -> bool,
) -> Result<(OwnedFd, Vec<u8>, i32), Verdict> {
  if !(2..=128).contains(&len) {
    return Err(err(libc::EINVAL));
  }
  let addr = read_mem(tid, addr_ptr, len).map_err(err)?;
  let sock = caller_socket(tid, fd).map_err(err)?;
  if !valid() {
    return Err(Verdict::Gone);
  }
  let Some(family) = sockopt_int(sock.as_raw_fd(), libc::SOL_SOCKET, libc::SO_DOMAIN) else {
    return Err(err(libc::ENOTSOCK));
  };
  if family != libc::AF_INET && family != libc::AF_INET6 {
    return Err(err(libc::EACCES));
  }
  Ok((sock, addr, family))
}

fn bind(tid: i32, fd: i32, addr_ptr: u64, len: usize, valid: &dyn Fn() -> bool) -> Verdict {
  let (sock, addr, family) = match socket_and_address(tid, fd, addr_ptr, len, valid) {
    Ok(t) => t,
    Err(v) => return v,
  };
  let v6only = family == libc::AF_INET6 && sockopt_int(sock.as_raw_fd(), libc::IPPROTO_IPV6, libc::IPV6_V6ONLY) == Some(1);
  let safe = match loopback_address_noting(family, &addr, v6only) {
    Ok((a, wild)) => {
      if wild {
        log::info!("A learner's server asked for every network interface; it was bound to loopback only.");
      }
      a
    }
    Err(e) => return err(e),
  };
  // SAFETY: bind reads `safe`, a sockaddr of the length passed, live for the call.
  if unsafe { libc::bind(sock.as_raw_fd(), safe.as_ptr() as *const libc::sockaddr, safe.len() as libc::socklen_t) } == 0 {
    Verdict::Return(0)
  } else {
    err(last_errno())
  }
}

fn listen(tid: i32, fd: i32, backlog: i32, valid: &dyn Fn() -> bool) -> Verdict {
  let sock = match caller_socket(tid, fd) {
    Ok(s) => s,
    Err(e) => return err(e),
  };
  if !valid() {
    return Verdict::Gone;
  }
  let family = sockopt_int(sock.as_raw_fd(), libc::SOL_SOCKET, libc::SO_DOMAIN).unwrap_or(-1);
  if family == libc::AF_INET || family == libc::AF_INET6 {
    // listen() on an unbound socket binds it to every interface on a port the system picks, which no bind rule ever
    // saw: refused. A bound one must be on loopback and a learner port (it can only have been bound here).
    let mut ss: libc::sockaddr_storage = unsafe { std::mem::zeroed() };
    let mut len = std::mem::size_of::<libc::sockaddr_storage>() as libc::socklen_t;
    // SAFETY: getsockname writes at most `len` bytes into `ss`.
    if unsafe { libc::getsockname(sock.as_raw_fd(), &mut ss as *mut _ as *mut libc::sockaddr, &mut len) } != 0 {
      return err(last_errno());
    }
    // SAFETY: `ss` is plain bytes of at least `len`.
    let bytes = unsafe { std::slice::from_raw_parts(&ss as *const _ as *const u8, len as usize) };
    let v6only = sockopt_int(sock.as_raw_fd(), libc::IPPROTO_IPV6, libc::IPV6_V6ONLY) == Some(1);
    let is_wild = match family {
      libc::AF_INET => bytes.len() >= 8 && bytes[4..8] == [0, 0, 0, 0],
      _ => bytes.len() >= 24 && bytes[8..24] == [0u8; 16],
    };
    if is_wild || loopback_address(family, bytes, v6only).is_err() {
      return err(libc::EACCES);
    }
  }
  // SAFETY: integers only, on the caller's own socket.
  if unsafe { libc::listen(sock.as_raw_fd(), backlog) } == 0 { Verdict::Return(0) } else { err(last_errno()) }
}

/// Where a learner's client may connect: loopback, on a learner port. `None` for anything else.
pub(crate) fn loopback_peer(family: i32, addr: &[u8]) -> Option<()> {
  let sa_family = u16::from_ne_bytes([*addr.first()?, *addr.get(1)?]) as i32;
  if sa_family != family {
    return None;
  }
  let port_ok = |p: u16| super::sandbox::LOOPBACK_PORTS.contains(&p);
  match family {
    libc::AF_INET if addr.len() >= 16 => {
      let port = u16::from_be_bytes([addr[2], addr[3]]);
      (addr[4] == 127 && port_ok(port)).then_some(())
    }
    libc::AF_INET6 if addr.len() >= 24 => {
      let port = u16::from_be_bytes([addr[2], addr[3]]);
      let ip = &addr[8..24];
      let loopback6 = ip[..15].iter().all(|b| *b == 0) && ip[15] == 1;
      let mapped_loopback = ip[..10].iter().all(|b| *b == 0) && ip[10] == 0xff && ip[11] == 0xff && ip[12] == 127;
      ((loopback6 || mapped_loopback) && port_ok(port)).then_some(())
    }
    _ => None,
  }
}

/// `connect` in serve mode. Landlock confines a connect's port, not its address, so a run could open a connection to a
/// learner port on any host (measured: a SYN for 1.1.1.1:7880 left the machine), which is a way out for anything the
/// run can read. The address is read once, checked to be loopback on a learner port, and the connect is made on the
/// caller's own socket (taken with `pidfd_getfd`) from that copy. A non-blocking socket is answered here at once (the
/// kernel returns EINPROGRESS); a blocking one by a short-lived thread, so a connect that waits (a full backlog) holds up
/// only its own caller, never the run's other supervised calls.
fn connect(run: &Run, tid: i32, fd: i32, addr_ptr: u64, len: usize, id: u64, valid: &dyn Fn() -> bool) -> Verdict {
  let (sock, addr, family) = match socket_and_address(tid, fd, addr_ptr, len, valid) {
    Ok(t) => t,
    Err(v) => return v,
  };
  let unspec = u16::from_ne_bytes([addr[0], addr[1]]) as i32 == libc::AF_UNSPEC;
  if !unspec && loopback_peer(family, &addr).is_none() {
    return err(libc::EACCES);
  }
  let do_connect = move |sock: &OwnedFd, addr: &[u8]| -> i64 {
    // SAFETY: connect reads `addr`, our copy of the caller's sockaddr, of the length passed.
    if unsafe { libc::connect(sock.as_raw_fd(), addr.as_ptr() as *const libc::sockaddr, addr.len() as libc::socklen_t) } == 0 {
      0
    } else {
      -(last_errno() as i64)
    }
  };
  // SAFETY: F_GETFL reads the open file's status flags; the copy shares them with the caller's descriptor.
  let nonblocking = unsafe { libc::fcntl(sock.as_raw_fd(), libc::F_GETFL) } & libc::O_NONBLOCK != 0;
  if unspec || nonblocking {
    return Verdict::Return(do_connect(&sock, &addr));
  }
  // SAFETY: dup returns a new descriptor for the listener, owned by the thread below, so it stays valid however long
  // the connect takes, even after this run's own listener is closed.
  let listener = unsafe { libc::fcntl(run.listener.as_raw_fd(), libc::F_DUPFD_CLOEXEC, 0) };
  if listener < 0 {
    return err(libc::EAGAIN);
  }
  // SAFETY: just created, owned by nothing else.
  let listener = unsafe { OwnedFd::from_raw_fd(listener) };
  let spawned = std::thread::Builder::new().name("jm-connect".into()).spawn(move || {
    let v = do_connect(&sock, &addr);
    let mut resp = SeccompNotifResp { id, val: 0, error: 0, flags: 0 };
    if v < 0 {
      resp.error = v as i32;
    }
    // SAFETY: SEND reads one seccomp_notif_resp. ENOENT (the caller is gone) needs no handling.
    unsafe { libc::ioctl(listener.as_raw_fd(), SECCOMP_IOCTL_NOTIF_SEND, &resp as *const SeccompNotifResp) };
  });
  match spawned {
    Ok(_) => Verdict::Deferred,
    Err(_) => err(libc::EAGAIN),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn v4(ip: [u8; 4], port: u16) -> Vec<u8> {
    let mut a = vec![0u8; 16];
    a[0..2].copy_from_slice(&(libc::AF_INET as u16).to_ne_bytes());
    a[2..4].copy_from_slice(&port.to_be_bytes());
    a[4..8].copy_from_slice(&ip);
    a
  }

  fn v6(ip: [u8; 16], port: u16) -> Vec<u8> {
    let mut a = vec![0u8; 28];
    a[0..2].copy_from_slice(&(libc::AF_INET6 as u16).to_ne_bytes());
    a[2..4].copy_from_slice(&port.to_be_bytes());
    a[8..24].copy_from_slice(&ip);
    a
  }

  #[test]
  fn the_wildcard_becomes_loopback_and_other_addresses_are_refused() {
    assert_eq!(loopback_address(libc::AF_INET, &v4([127, 0, 0, 1], 7870), false).unwrap(), v4([127, 0, 0, 1], 7870));
    assert_eq!(loopback_address(libc::AF_INET, &v4([0, 0, 0, 0], 7871), false).unwrap(), v4([127, 0, 0, 1], 7871));
    assert_eq!(loopback_address(libc::AF_INET, &v4([127, 1, 2, 3], 7899), false).unwrap(), v4([127, 1, 2, 3], 7899));
    assert_eq!(loopback_address(libc::AF_INET, &v4([192, 168, 1, 5], 7870), false), Err(libc::EACCES));
    assert_eq!(loopback_address(libc::AF_INET, &v4([10, 0, 0, 1], 7870), false), Err(libc::EACCES));
    assert_eq!(loopback_address(libc::AF_INET, &v4([127, 0, 0, 1], 0), false), Err(libc::EACCES), "port 0 stays refused");
    assert_eq!(loopback_address(libc::AF_INET, &v4([127, 0, 0, 1], 8080), false), Err(libc::EACCES), "not a learner port");
    assert_eq!(loopback_address(libc::AF_INET, &v4([127, 0, 0, 1], 7870)[..8], false), Err(libc::EINVAL));
    assert_eq!(loopback_address(libc::AF_INET6, &v4([127, 0, 0, 1], 7870), false), Err(libc::EAFNOSUPPORT));

    let any = [0u8; 16];
    let mut lo = [0u8; 16];
    lo[15] = 1;
    let mut mapped_lo = [0u8; 16];
    mapped_lo[10] = 0xff;
    mapped_lo[11] = 0xff;
    mapped_lo[12..].copy_from_slice(&[127, 0, 0, 1]);
    let mut mapped_any = mapped_lo;
    mapped_any[12..].copy_from_slice(&[0, 0, 0, 0]);
    let mut mapped_lan = mapped_lo;
    mapped_lan[12..].copy_from_slice(&[192, 168, 0, 9]);
    let mut global = [0u8; 16];
    global[0] = 0x20;
    global[1] = 0x01;
    global[15] = 7;
    assert_eq!(loopback_address(libc::AF_INET6, &v6(lo, 7880), false).unwrap(), v6(lo, 7880));
    assert_eq!(loopback_address(libc::AF_INET6, &v6(any, 7880), true).unwrap(), v6(lo, 7880), "v6-only wildcard -> ::1");
    assert_eq!(loopback_address(libc::AF_INET6, &v6(any, 7880), false).unwrap(), v6(mapped_lo, 7880), "dual stack -> 127.0.0.1");
    assert_eq!(loopback_address(libc::AF_INET6, &v6(mapped_any, 7880), false).unwrap(), v6(mapped_lo, 7880));
    assert_eq!(loopback_address(libc::AF_INET6, &v6(mapped_lo, 7880), false).unwrap(), v6(mapped_lo, 7880));
    assert_eq!(loopback_address(libc::AF_INET6, &v6(mapped_lan, 7880), false), Err(libc::EACCES));
    assert_eq!(loopback_address(libc::AF_INET6, &v6(global, 7880), false), Err(libc::EACCES));
    assert_eq!(loopback_address(libc::AF_INET6, &v6(lo, 22), false), Err(libc::EACCES));
    assert_eq!(loopback_address(libc::AF_UNIX, &[1, 0, b'/', b'x'], false), Err(libc::EACCES));
  }

  #[test]
  fn proc_self_names_the_caller() {
    assert_eq!(caller_proc_path(b"/proc/self/fd/3", 41, 42), b"/proc/41/fd/3");
    assert_eq!(caller_proc_path(b"/proc/self", 41, 42), b"/proc/41");
    assert_eq!(caller_proc_path(b"/proc/thread-self/fd/3", 41, 42), b"/proc/41/task/42/fd/3");
    assert_eq!(caller_proc_path(b"/proc/selfish/x", 41, 42), b"/proc/selfish/x");
    assert_eq!(caller_proc_path(b"src/a.txt", 41, 42), b"src/a.txt");
  }

  #[test]
  fn the_kernel_structs_have_the_kernels_sizes() {
    assert_eq!(std::mem::size_of::<SeccompData>(), 64);
    assert_eq!(std::mem::size_of::<SeccompNotif>(), 80);
    assert_eq!(std::mem::size_of::<SeccompNotifResp>(), 24);
    assert_eq!(std::mem::size_of::<OpenHow>(), 24);
    assert_eq!(SECCOMP_IOCTL_NOTIF_RECV >> 16 & 0x3fff, 80);
    assert_eq!(SECCOMP_IOCTL_NOTIF_SEND >> 16 & 0x3fff, 24);
  }

  #[test]
  fn this_host_lets_the_app_read_its_own_children() {
    // Not an assertion about every host (Yama 2 forbids it, and the routes are then off): this one is the test host,
    // and the supervised containment tests below are meaningful only if it is true here.
    let yama = std::fs::read_to_string("/proc/sys/kernel/yama/ptrace_scope").ok().and_then(|s| s.trim().parse::<i32>().ok()).unwrap_or(0);
    if yama < 2 {
      assert!(memory_access_available(), "the probe should succeed with ptrace_scope {yama}");
    }
  }
}
