//! Seccomp-BPF syscall filtering — the kernel-facing layer of the sandbox.
//!
//! Bubblewrap or Landlock decides what the sandboxed child can SEE (read-only root, workspace writes,
//! network rules). This decides what it can ASK THE KERNEL TO DO. They are different attack
//! surfaces: a filesystem-perfect sandbox still exposes every syscall in the kernel's surface to
//! code the learner or the AI mentor wrote, and kernel bugs are reached through syscalls, not
//! through paths.
//!
//! WHY A DENY-LIST, NOT AN ALLOW-LIST. The triage item asked for an allow-list. For `rustc` and
//! `cargo` that is not honestly achievable: they touch a large, version-dependent, and
//! platform-dependent syscall surface (threads, mmap, io scheduling, dynamic linking, LTO
//! spawning), and an allow-list that must not break a compiler ends up either enormous or
//! routinely broken by a toolchain update — and a filter that breaks the product gets disabled,
//! which is worse than a narrower filter that stays on. What IS achievable is closing the
//! syscalls with no legitimate role in compiling and running a learning exercise, which is the same
//! set container runtimes deny by default: process inspection and injection, kernel module
//! loading, mount/namespace manipulation, kernel tracing, key management, clock and system
//! control, and `io_uring` (a repeated source of sandbox-escape CVEs). Stated plainly here so
//! nobody reads "seccomp" as a stronger claim than it is. Two more belong to this product: leaving the run's
//! process group or session (`setsid`, `setpgid`), because the app stops a run by signalling its group and a
//! process that left it outlived the run and the app; and `clone` with a namespace flag, which is `unshare`.
//!
//! WHY HAND-ROLLED BYTECODE. Classic BPF for seccomp is a small, fully specified format, and this
//! filter is ~40 lines of it. A crate would add supply-chain surface to a product that gates on
//! `cargo-deny` and ships to air-gapped machines; the escape suite proves the filter works
//! empirically either way, which is the evidence that actually matters.

#![cfg(target_os = "linux")]

use std::io;

/// The fd number the filter is handed to bwrap on. Any free number works; 10 is clear of stdio
/// and of anything Rust's `Command` plumbing uses.
pub const SECCOMP_FD: i32 = 10;

// ---------------------------------------------------------------- classic-BPF encoding

const BPF_LD_W_ABS: u16 = 0x20; // BPF_LD | BPF_W | BPF_ABS
const BPF_JEQ_K: u16 = 0x15; // BPF_JMP | BPF_JEQ | BPF_K
const BPF_ALU_AND_K: u16 = 0x54; // BPF_ALU | BPF_AND | BPF_K
const BPF_RET_K: u16 = 0x06; // BPF_RET | BPF_K
const BPF_JGE_K: u16 = 0x35; // BPF_JMP | BPF_JGE | BPF_K

/// x86_64 system call numbers with this bit set use the x32 ABI under the same `AUDIT_ARCH`; a filter
/// that compares plain numbers is bypassed through them, so they are killed outright.
const X32_SYSCALL_BIT: u32 = 0x4000_0000;

/// Offsets into `struct seccomp_data`.
const OFF_NR: u32 = 0;
const OFF_ARCH: u32 = 4;
const OFF_ARGS0: u32 = 16;
const OFF_ARGS1: u32 = 24;
const OFF_ARGS2: u32 = 32;
const OFF_ARGS3: u32 = 40;

const AF_INET: u32 = 2;
const AF_INET6: u32 = 10;
const AF_UNIX: u32 = 1;
const SOCK_STREAM: u32 = 1;
const SOCK_SEQPACKET: u32 = 5;
const IPPROTO_TCP: u32 = 6;
const MSG_FASTOPEN: u32 = 0x2000_0000;
/// CLONE_NEWNS | CLONE_NEWCGROUP | CLONE_NEWUTS | CLONE_NEWIPC | CLONE_NEWUSER | CLONE_NEWPID | CLONE_NEWNET.
const CLONE_NAMESPACE_FLAGS: u32 = 0x0002_0000 | 0x0200_0000 | 0x0400_0000 | 0x0800_0000 | 0x1000_0000 | 0x2000_0000 | 0x4000_0000;
const TIOCSTI: u32 = 0x5412;
const TIOCLINUX: u32 = 0x541C;
const FIOSETOWN: u32 = 0x8901;
const SIOCSPGRP: u32 = 0x8902;
const F_SETOWN: u32 = 8;
const F_SETSIG: u32 = 10;
const F_SETOWN_EX: u32 = 15;

/// The system calls the filter has rules for, by number on this architecture.
struct Numbers {
    socket: u32,
    socketpair: u32,
    clone: u32,
    clone3: u32,
    ioctl: u32,
    fcntl: u32,
    bind: u32,
    connect: u32,
    listen: u32,
    sendto: u32,
    sendmsg: u32,
    sendmmsg: u32,
    kill: u32,
    tkill: u32,
    tgkill: u32,
    rt_sigqueueinfo: u32,
    rt_tgsigqueueinfo: u32,
    pidfd_send_signal: u32,
    fchmodat: u32,
    fchmodat2: u32,
    fchmod: u32,
    fchown: u32,
    /// The bare path form, which only x86_64 has (aarch64 reaches it through `fchmodat`).
    chmod: Option<u32>,
    utimensat: u32,
    /// The older forms of setting a file's times by path, which only x86_64 has: `utime`, `utimes`, `futimesat`.
    legacy_utimes: &'static [u32],
}

/// `None` on an architecture with no table, like `blocked_syscalls`.
const fn numbers() -> Option<Numbers> {
    #[cfg(target_arch = "aarch64")]
    {
        Some(Numbers {
            socket: 198, socketpair: 199, clone: 220, clone3: 435, ioctl: 29, fcntl: 25, bind: 200, connect: 203,
            listen: 201, sendto: 206, sendmsg: 211, sendmmsg: 269, kill: 129, tkill: 130, tgkill: 131,
            rt_sigqueueinfo: 138, rt_tgsigqueueinfo: 240, pidfd_send_signal: 424, fchmodat: 53, fchmodat2: 452, fchmod: 52, fchown: 55,
            chmod: None, utimensat: 88, legacy_utimes: &[],
        })
    }
    #[cfg(target_arch = "x86_64")]
    {
        Some(Numbers {
            socket: 41, socketpair: 53, clone: 56, clone3: 435, ioctl: 16, fcntl: 72, bind: 49, connect: 42,
            listen: 50, sendto: 44, sendmsg: 46, sendmmsg: 307, kill: 62, tkill: 200, tgkill: 234,
            rt_sigqueueinfo: 129, rt_tgsigqueueinfo: 297, pidfd_send_signal: 424, fchmodat: 268, fchmodat2: 452, fchmod: 91, fchown: 93,
            chmod: Some(90), utimensat: 280, legacy_utimes: &[132, 235, 261],
        })
    }
    #[cfg(not(any(target_arch = "aarch64", target_arch = "x86_64")))]
    {
        None
    }
}

const SECCOMP_RET_ALLOW: u32 = 0x7fff_0000;
const SECCOMP_RET_ERRNO: u32 = 0x0005_0000;
const SECCOMP_RET_KILL_PROCESS: u32 = 0x8000_0000;
const SECCOMP_RET_USER_NOTIF: u32 = 0x7fc0_0000;
const EPERM: u32 = 1;
const ENOSYS: u32 = 38;

/// `AUDIT_ARCH_*` for the architecture this binary was built for.
///
/// The arch check is not ceremony: seccomp filters on syscall NUMBERS, and the same number means
/// different things on different ABIs. A filter without it can be bypassed by entering through a
/// secondary ABI, so a mismatch kills the process rather than falling through to allow.
const fn audit_arch() -> u32 {
    #[cfg(target_arch = "aarch64")]
    {
        0xC000_00B7 // AUDIT_ARCH_AARCH64
    }
    #[cfg(target_arch = "x86_64")]
    {
        0xC000_003E // AUDIT_ARCH_X86_64
    }
    #[cfg(not(any(target_arch = "aarch64", target_arch = "x86_64")))]
    {
        0 // no table for this arch — `blocked_syscalls` is empty there, see below
    }
}

/// One `struct sock_filter`: 8 bytes, native endian.
fn insn(code: u16, jt: u8, jf: u8, k: u32) -> [u8; 8] {
    let mut b = [0u8; 8];
    b[0..2].copy_from_slice(&code.to_ne_bytes());
    b[2] = jt;
    b[3] = jf;
    b[4..8].copy_from_slice(&k.to_ne_bytes());
    b
}

#[cfg(target_arch = "aarch64")]
fn aarch64_blocked_syscalls() -> &'static [(u32, &'static str)] {
    &[
        (117, "ptrace"),               // inspect/inject into other processes
        (280, "bpf"),                  // load BPF programs
        (105, "init_module"),
        (273, "finit_module"),
        (106, "delete_module"),
        (104, "kexec_load"),
        (294, "kexec_file_load"),
        (40, "mount"),                 // remount the sandbox's own view
        (39, "umount2"),
        (41, "pivot_root"),
        (51, "chroot"),
        (97, "unshare"),               // nest new namespaces
        (268, "setns"),
        (241, "perf_event_open"),      // kernel tracing
        (282, "userfaultfd"),          // a recurring exploit primitive
        (270, "process_vm_readv"),
        (271, "process_vm_writev"),
        (425, "io_uring_setup"),       // repeated sandbox-escape CVE surface
        (426, "io_uring_enter"),
        (427, "io_uring_register"),
        (217, "add_key"),
        (219, "keyctl"),
        (218, "request_key"),
        (112, "settimeofday"),
        (113, "clock_settime"),
        (171, "adjtimex"),
        (142, "reboot"),
        (224, "swapon"),
        (225, "swapoff"),
        (60, "quotactl"),
        (157, "setsid"),               // leave the run's session and process group: outlive its stop
        (154, "setpgid"),              // leave the run's process group, or join another
        (438, "pidfd_getfd"),          // take a file descriptor out of another process
        (440, "process_madvise"),      // act on another process's memory
        // chown by PATH: Landlock has no owner-change right and a run has no reason to change a file's owner. seccomp
        // cannot read the path, so the path-based form is refused outright; the fd-based `fchown` stays. chmod by path
        // is NOT refused: `shutil.copy2`/`copytree` set the copy's mode through it and treat EPERM as fatal, so a blanket
        // refusal broke ordinary Python (the pack's own gates caught it). chmod outside the workspace needs a path-aware
        // supervisor (SANDBOX.md). On aarch64 the C library reaches `os.chown` through this *at form.
        (54, "fchownat"),
        // Extended attributes: Landlock has no right for them, so a run could write (and read back) `user.*` attributes
        // on any file the user owns, outside the workspace too (measured). Nothing a lesson runs sets one; Python's
        // `shutil.copy2` copies them but ignores EPERM. Reading them stays open.
        (5, "setxattr"),
        (6, "lsetxattr"),
        (7, "fsetxattr"),
        (14, "removexattr"),
        (15, "lremovexattr"),
        (16, "fremovexattr"),
        (463, "setxattrat"),
        (466, "removexattrat"),
    ]
}

#[cfg(target_arch = "x86_64")]
fn x86_64_blocked_syscalls() -> &'static [(u32, &'static str)] {
    &[
        (101, "ptrace"),
        (321, "bpf"),
        (175, "init_module"),
        (313, "finit_module"),
        (176, "delete_module"),
        (246, "kexec_load"),
        (320, "kexec_file_load"),
        (165, "mount"),
        (166, "umount2"),
        (155, "pivot_root"),
        (161, "chroot"),
        (272, "unshare"),
        (308, "setns"),
        (298, "perf_event_open"),
        (323, "userfaultfd"),
        (310, "process_vm_readv"),
        (311, "process_vm_writev"),
        (425, "io_uring_setup"),
        (426, "io_uring_enter"),
        (427, "io_uring_register"),
        (248, "add_key"),
        (250, "keyctl"),
        (249, "request_key"),
        (164, "settimeofday"),
        (227, "clock_settime"),
        (159, "adjtimex"),
        (169, "reboot"),
        (167, "swapon"),
        (168, "swapoff"),
        (179, "quotactl"),
        (112, "setsid"),
        (109, "setpgid"),
        (438, "pidfd_getfd"),
        (440, "process_madvise"),
        // chown by PATH (see the aarch64 table for why, and why chmod is not here): the bare and the *at forms, since
        // x86_64 has both; the fd-based `fchown` (93) stays allowed.
        (92, "chown"),
        (94, "lchown"),
        (260, "fchownat"),
        // Extended attributes (see the aarch64 table).
        (188, "setxattr"),
        (189, "lsetxattr"),
        (190, "fsetxattr"),
        (197, "removexattr"),
        (198, "lremovexattr"),
        (199, "fremovexattr"),
        (463, "setxattrat"),
        (466, "removexattrat"),
    ]
}

/// The denied syscalls, by number, for this architecture.
///
/// Written as explicit numbers per arch rather than pulled from `libc` because not every one of
/// these is exposed as a constant on every platform, and a silently-missing name would silently
/// shrink the filter. An architecture with no table returns empty — and `filter_program` then
/// refuses to build a filter at all rather than installing one that denies nothing while
/// reporting itself active.
fn blocked_syscalls() -> &'static [(u32, &'static str)] {
    #[cfg(target_arch = "aarch64")]
    {
        aarch64_blocked_syscalls()
    }
    #[cfg(target_arch = "x86_64")]
    {
        x86_64_blocked_syscalls()
    }
    #[cfg(not(any(target_arch = "aarch64", target_arch = "x86_64")))]
    {
        &[]
    }
}

/// What `socket()` may create. The deny-list applies under every policy; this is the network half.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SocketPolicy {
    /// No rule on `socket()`: bubblewrap's empty network namespace is what isolates the network, and its
    /// serve bridge needs a unix socket. The filter bubblewrap has always installed.
    Unrestricted,
    /// No `socket()` at all. Under Landlock there is no network namespace, so a unix socket could connect
    /// to the host's own sockets (the session D-Bus, through which a process can ask systemd to start
    /// another, unconfined) and an IP socket could reach the network. `socketpair()` stays allowed: it
    /// connects only the two ends it creates, and async runtimes use it for their own wakeups.
    NoSockets,
    /// Serve under Landlock ABI 4: only `AF_INET`/`AF_INET6` stream sockets, whose `bind` and `connect`
    /// Landlock then confines to `sandbox::LOOPBACK_PORTS`. No unix sockets (as above), no UDP.
    IpStreamOnly,
}

/// What a filter does beyond its deny-list and socket policy: which system calls it hands to the supervisor in the app
/// (`supervise.rs`, through `SECCOMP_RET_USER_NOTIF`) instead of deciding them itself. A filter with any of these must
/// be installed with a listener the supervisor holds (`supervise::install_and_hand_over`); without one the kernel
/// answers each routed call with ENOSYS, which refuses it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Supervised {
    /// `bind` and `listen` go to the supervisor, which performs them on loopback and a learner port only. Landlock
    /// confines ports, not addresses: without this a learner's server on `0.0.0.0` was reachable from the LAN, and
    /// `listen` on an unbound socket binds every interface on a port no bind rule saw. Only under `IpStreamOnly` (the
    /// only policy with IP sockets).
    pub network: bool,
    /// The calls that signal another process (`kill`, `tkill`, `tgkill`, `rt_sigqueueinfo`, `rt_tgsigqueueinfo`) go to
    /// the supervisor, which lets a signal reach only the run's own processes. pid 0 (the caller's own group) is let
    /// through here; pid -1 and the `protected` targets passed beside this are refused here, before the supervisor.
    /// Below Landlock ABI 6 only; from ABI 6 Landlock scopes signals to the sandbox itself.
    pub signals: bool,
    /// `chmod`, `fchmodat` and `fchmodat2`, and the descriptor forms `fchmod` and `fchown`, go to the supervisor, which
    /// changes a mode or owner only of a file inside the workspace. A filter cannot read the path or resolve the
    /// descriptor, and refusing them all broke `shutil.copy2`/`copytree`. (A read-only descriptor is enough for
    /// `fchmod`, so a file the run may only read, such as the pack's toolchain, was open to it.)
    pub chmod: bool,
}

impl Supervised {
    pub fn any(&self) -> bool {
        self.network || self.signals || self.chmod
    }
}

/// A jump target, resolved by `assemble`. Classic BPF jumps are relative to the FOLLOWING instruction
/// and fit in one byte; hand-computed offsets are where hand-written filters go wrong, so they are never
/// written by hand here.
#[derive(Clone, Copy)]
enum To {
    Next,
    Skip(u32),
    Allow,
    Errno,
    Enosys,
    Notify,
}

struct Ins {
    code: u16,
    jt: To,
    jf: To,
    k: u32,
}

fn op(code: u16, k: u32) -> Ins {
    Ins { code, jt: To::Next, jf: To::Next, k }
}

fn jeq(k: u32, jt: To, jf: To) -> Ins {
    Ins { code: BPF_JEQ_K, jt, jf, k }
}

/// Append the return instructions and resolve every jump; `None` if an offset would not fit.
fn assemble(body: Vec<Ins>) -> Option<Vec<u8>> {
    let n = body.len() as u32;
    // The shared returns at the end. n + 2 (RET KILL_PROCESS) is no longer a jump target, since the header kills
    // locally; it stays so the shared returns keep their places.
    let (allow, errno, enosys, notify) = (n, n + 1, n + 3, n + 4);
    let mut prog = Vec::with_capacity((body.len() + 5) * 8);
    for (i, ins) in body.iter().enumerate() {
        let i = i as u32;
        let resolve = |t: To| -> Option<u8> {
            let target = match t {
                To::Next => i + 1,
                To::Skip(k) => i + 1 + k,
                To::Allow => allow,
                To::Errno => errno,
                To::Enosys => enosys,
                To::Notify => notify,
            };
            u8::try_from(target.checked_sub(i + 1)?).ok()
        };
        let (jt, jf) = if ins.code & 0x07 == 0x05 { (resolve(ins.jt)?, resolve(ins.jf)?) } else { (0, 0) };
        prog.extend_from_slice(&insn(ins.code, jt, jf, ins.k));
    }
    prog.extend_from_slice(&insn(BPF_RET_K, 0, 0, SECCOMP_RET_ALLOW));
    prog.extend_from_slice(&insn(BPF_RET_K, 0, 0, SECCOMP_RET_ERRNO | EPERM));
    prog.extend_from_slice(&insn(BPF_RET_K, 0, 0, SECCOMP_RET_KILL_PROCESS));
    prog.extend_from_slice(&insn(BPF_RET_K, 0, 0, SECCOMP_RET_ERRNO | ENOSYS));
    prog.extend_from_slice(&insn(BPF_RET_K, 0, 0, SECCOMP_RET_USER_NOTIF));
    Some(prog)
}

/// One rule on a system call's arguments: `JEQ nr ? <rule> : skip it`. Every rule must end in a return (ALLOW, ERRNO,
/// ENOSYS or NOTIFY), never fall through: what follows compares the accumulator with system call numbers, and after
/// a rule it holds an argument instead.
fn rule(body: &mut Vec<Ins>, nr: u32, rule: Vec<Ins>) {
    body.push(jeq(nr, To::Next, To::Skip(rule.len() as u32)));
    body.extend(rule);
}

/// The filter bubblewrap has always installed: the deny-list, no rule on `socket()`.
pub fn filter_program() -> Option<Vec<u8>> {
    filter_program_for(SocketPolicy::Unrestricted)
}

/// Build the BPF program for a socket policy, with nothing supervised.
pub fn filter_program_for(policy: SocketPolicy) -> Option<Vec<u8>> {
    filter_program_with(policy, Supervised::default(), &[])
}

/// Build the BPF program for a socket policy with the signals routed to the supervisor, refusing `protected` (and pid
/// -1) as signal targets outright. For the Landlock path below ABI 6, where Landlock does not scope signals itself.
pub fn filter_program_signal_guarded(policy: SocketPolicy, protected: &[i32]) -> Option<Vec<u8>> {
    filter_program_with(policy, Supervised { network: false, signals: true, chmod: false }, protected)
}

/// Build the BPF program for a socket policy and a set of supervised calls.
///
/// ```text
///   LD   arch;  JEQ expected ? skip : next;  RET KILL
///   LD   nr;    (x86_64) JGE 0x40000000 ? next : skip;  RET KILL     x32 numbers would bypass the deny-list
///   signals:       kill, tkill, tgkill, rt_(tg)sigqueueinfo with pid 0 ? ALLOW; with pid -1 or a `protected`
///                  target ? ERRNO; any other target ? NOTIFY (the supervisor allows only the run's own). Each
///                  rule returns locally, so a long `protected` list cannot push a jump past 255 instructions
///   JEQ  socket ? <socket policy> : next
///        NoSockets: ERRNO.  IpStreamOnly: family INET or INET6, type STREAM, protocol 0 or TCP, else ERRNO
///   JEQ  socketpair ? (unix stream or seqpacket ? ALLOW : ERRNO) : next     (not Unrestricted)
///   JEQ  clone ? (no namespace flag ? ALLOW : ERRNO) : next
///   JEQ  clone3 ? ENOSYS : next                      its flags sit in memory a filter cannot read
///   JEQ  ioctl ? (TIOCSTI, TIOCLINUX, [FIOSETOWN, SIOCSPGRP] ? ERRNO : ALLOW) : next
///   IpStreamOnly:  sendto, sendmsg, sendmmsg with MSG_FASTOPEN ? ERRNO     a connect that skips connect()
///   network:       bind, listen, connect ? NOTIFY
///   signals:       pidfd_send_signal ? ERRNO;  fcntl F_SETOWN, F_SETSIG, F_SETOWN_EX ? ERRNO
///   chmod:         chmod (x86_64), fchmodat, fchmodat2, fchmod, fchown, utimensat ? NOTIFY (the supervisor allows
///                  only the workspace); utime, utimes, futimesat (x86_64) ? ENOSYS
///   <deny-list>    JEQ blocked_i ? ERRNO : next ... ALLOW
///   RET ALLOW;  RET ERRNO(EPERM);  RET KILL_PROCESS;  RET ERRNO(ENOSYS);  RET USER_NOTIF
/// ```
///
/// `protected` is the set of signal targets the run must not reach, known when the filter is built: the app's pid, the
/// app's process group as a negative pgid, the reaper. It is used only when `supervised.signals` is set, and refuses
/// those targets (and the `kill(-1)` broadcast) without a round trip; every other positive or negative target goes to
/// the supervisor, which allows only the run's own processes (a pure BPF filter cannot decide that: the run's own pid
/// is not known until after fork, and a positive pid carries no family).
pub fn filter_program_with(policy: SocketPolicy, supervised: Supervised, protected: &[i32]) -> Option<Vec<u8>> {
    let blocked = blocked_syscalls();
    let n = numbers()?;
    if blocked.is_empty() || audit_arch() == 0 {
        // No table for this architecture: report no filter rather than install a permissive one.
        // `sandbox_status()` then reports seccomp inactive, which is honest and testable.
        return None;
    }
    // The header and the signal rules return locally (a RET right beside the test) rather than jumping to the shared
    // returns at the end: a classic-BPF jump spans at most 255 instructions, and the signal rules grow with the number
    // of protected targets, so a far jump across them could stop the program assembling (and a run would then get no
    // filter at all).
    let mut body = vec![
        op(BPF_LD_W_ABS, OFF_ARCH),
        jeq(audit_arch(), To::Skip(1), To::Next),
        op(BPF_RET_K, SECCOMP_RET_KILL_PROCESS),
        op(BPF_LD_W_ABS, OFF_NR),
    ];
    if cfg!(target_arch = "x86_64") {
        body.push(Ins { code: BPF_JGE_K, jt: To::Next, jf: To::Skip(1), k: X32_SYSCALL_BIT });
        body.push(op(BPF_RET_K, SECCOMP_RET_KILL_PROCESS));
    }
    if supervised.signals {
        // pid -1 (every process the user may signal) and each `protected` target are refused; pid 0 (the caller's own
        // process group, which is the run's) is allowed; every other target goes to the supervisor. Laid out as
        //   LD a0; JEQ 0 ? ->ALLOW; JEQ t_1 ? ->ERRNO; ... JEQ t_m ? ->ERRNO; RET NOTIFY; RET ERRNO; RET ALLOW
        let forbidden: Vec<u32> = std::iter::once(u32::MAX).chain(protected.iter().map(|p| *p as u32)).collect();
        let m = forbidden.len() as u32;
        if m + 5 > 255 {
            return None; // the caller caps the list well below this; never install a rule that cannot be encoded
        }
        for nr in [n.kill, n.tkill, n.tgkill, n.rt_sigqueueinfo, n.rt_tgsigqueueinfo] {
            let mut r = vec![op(BPF_LD_W_ABS, OFF_ARGS0), jeq(0, To::Skip(m + 2), To::Next)];
            for (k, t) in forbidden.iter().enumerate() {
                r.push(jeq(*t, To::Skip(m - k as u32), To::Next));
            }
            r.push(op(BPF_RET_K, SECCOMP_RET_USER_NOTIF));
            r.push(op(BPF_RET_K, SECCOMP_RET_ERRNO | EPERM));
            r.push(op(BPF_RET_K, SECCOMP_RET_ALLOW));
            rule(&mut body, nr, r);
        }
    }
    match policy {
        SocketPolicy::Unrestricted => {}
        // `NoSockets` is one unconditional ERRNO, written as a JEQ whose branches agree.
        SocketPolicy::NoSockets => rule(&mut body, n.socket, vec![jeq(0, To::Errno, To::Errno)]),
        SocketPolicy::IpStreamOnly => rule(&mut body, n.socket, vec![
            op(BPF_LD_W_ABS, OFF_ARGS0),
            jeq(AF_INET, To::Skip(1), To::Next),
            jeq(AF_INET6, To::Next, To::Errno),
            op(BPF_LD_W_ABS, OFF_ARGS1),
            op(BPF_ALU_AND_K, 0xf),
            jeq(SOCK_STREAM, To::Next, To::Errno),
            // TCP only: SCTP and MPTCP are stream sockets too, and Landlock's port rules cover TCP.
            op(BPF_LD_W_ABS, OFF_ARGS2),
            jeq(0, To::Allow, To::Next),
            jeq(IPPROTO_TCP, To::Allow, To::Errno),
        ]),
    }
    if policy != SocketPolicy::Unrestricted {
        // A connected pair only. A datagram pair can be re-aimed (`connect`, or `sendto` with an address) at any unix
        // socket on the host by its path, which is the reach `socket()` is refused for.
        rule(&mut body, n.socketpair, vec![
            op(BPF_LD_W_ABS, OFF_ARGS0),
            jeq(AF_UNIX, To::Next, To::Errno),
            op(BPF_LD_W_ABS, OFF_ARGS1),
            op(BPF_ALU_AND_K, 0xf),
            jeq(SOCK_STREAM, To::Allow, To::Next),
            jeq(SOCK_SEQPACKET, To::Allow, To::Errno),
        ]);
    }
    // `unshare` is on the deny-list; `clone` with a namespace flag is the same request by another door.
    rule(&mut body, n.clone, vec![
        op(BPF_LD_W_ABS, OFF_ARGS0),
        op(BPF_ALU_AND_K, CLONE_NAMESPACE_FLAGS),
        jeq(0, To::Allow, To::Errno),
    ]);
    // clone3 passes its flags in memory, out of a filter's reach. ENOSYS is the answer the C library expects from a
    // kernel without it: glibc then uses clone, which the rule above checks. Container runtimes answer the same.
    rule(&mut body, n.clone3, vec![jeq(0, To::Enosys, To::Enosys)]);
    // Typing into the terminal the app was started from (TIOCSTI) and the console's selection and paste (TIOCLINUX).
    // With signals supervised, also giving a file's SIGIO to another process (FIOSETOWN, SIOCSPGRP).
    let mut ioctl = vec![op(BPF_LD_W_ABS, OFF_ARGS1), jeq(TIOCSTI, To::Errno, To::Next), jeq(TIOCLINUX, To::Errno, To::Next)];
    if supervised.signals {
        ioctl.push(jeq(FIOSETOWN, To::Errno, To::Next));
        ioctl.push(jeq(SIOCSPGRP, To::Errno, To::Next));
    }
    ioctl.push(jeq(0, To::Allow, To::Allow));
    rule(&mut body, n.ioctl, ioctl);
    if policy == SocketPolicy::IpStreamOnly {
        // TCP Fast Open connects from inside a send, without the connect() that Landlock and the supervisor check.
        for (nr, flags_at) in [(n.sendto, OFF_ARGS3), (n.sendmsg, OFF_ARGS2), (n.sendmmsg, OFF_ARGS3)] {
            rule(&mut body, nr, vec![
                op(BPF_LD_W_ABS, flags_at),
                op(BPF_ALU_AND_K, MSG_FASTOPEN),
                jeq(0, To::Allow, To::Errno),
            ]);
        }
    }
    if supervised.network {
        // connect too: Landlock confines its port, not its address, so a run could reach a learner port on any host on
        // the LAN or the internet (measured: a SYN left for 1.1.1.1:7880). The supervisor connects to loopback only.
        for nr in [n.bind, n.listen, n.connect] {
            body.push(jeq(nr, To::Notify, To::Next));
        }
    }
    if supervised.chmod {
        // utimensat with them: Landlock has no right for a file's times either, so a run could set them on any file the
        // user owns (measured). The older x86_64 forms are answered ENOSYS; the C library sets times with utimensat.
        for nr in n.chmod.into_iter().chain([n.fchmodat, n.fchmodat2, n.fchmod, n.fchown, n.utimensat]) {
            body.push(jeq(nr, To::Notify, To::Next));
        }
        for nr in n.legacy_utimes {
            body.push(jeq(*nr, To::Enosys, To::Next));
        }
    }
    if supervised.signals {
        // Its target is a descriptor the filter cannot resolve to a pid: refused.
        body.push(jeq(n.pidfd_send_signal, To::Errno, To::Next));
        // Which process hears SIGIO (or the signal F_SETSIG names) for a file: refused, it can be aimed at any process.
        rule(&mut body, n.fcntl, vec![
            op(BPF_LD_W_ABS, OFF_ARGS1),
            jeq(F_SETOWN, To::Errno, To::Next),
            jeq(F_SETSIG, To::Errno, To::Next),
            jeq(F_SETOWN_EX, To::Errno, To::Allow),
        ]);
    }
    for (nr, _name) in blocked {
        body.push(jeq(*nr, To::Errno, To::Next));
    }
    assemble(body)
}

pub fn filter_fits() -> bool {
    blocked_syscalls().len() < 240
}

/// Put the filter in an anonymous in-memory file and return its fd.
pub fn filter_memfd() -> io::Result<Option<std::os::fd::OwnedFd>> {
    filter_memfd_for(SocketPolicy::Unrestricted)
}

/// Put the filter for a socket policy in an anonymous in-memory file and return its fd.
pub fn filter_memfd_for(policy: SocketPolicy) -> io::Result<Option<std::os::fd::OwnedFd>> {
    use std::os::fd::FromRawFd;

    let Some(prog) = filter_program_for(policy) else {
        return Ok(None);
    };

    // SAFETY: memfd_create reads a NUL-terminated C string literal that lives for the whole program, and returns a new
    // fd or -1. Not CLOEXEC on purpose: bwrap's child must inherit it (it is dup'ed to SECCOMP_FD before exec).
    let fd = unsafe { libc::memfd_create(c"journeyman-seccomp".as_ptr(), 0) };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `fd` was just returned by memfd_create, is open, and nothing else owns it, so the OwnedFd may close it.
    let owned = unsafe { std::os::fd::OwnedFd::from_raw_fd(fd) };
    // The bytes go in and the offset back to the start through a File: write_all retries short writes and EINTR.
    use std::io::{Seek, Write};
    let mut file = std::fs::File::from(owned);
    file.write_all(&prog)?;
    file.seek(io::SeekFrom::Start(0))?;
    Ok(Some(std::os::fd::OwnedFd::from(file)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Run a filter the way the kernel does, over one system call, and return the action. A behavioral
    /// check: it tests what the program DOES, so a wrong jump offset shows up as a wrong action.
    fn run(prog: &[u8], arch: u32, nr: u32, a0: u32, a1: u32) -> u32 {
        run_args(prog, arch, nr, [a0, a1, 0, 0])
    }

    /// As `run`, with the low halves of the first four arguments.
    fn run_args(prog: &[u8], arch: u32, nr: u32, args: [u32; 4]) -> u32 {
        let insns: Vec<(u16, u8, u8, u32)> = prog
            .chunks(8)
            .map(|c| {
                (u16::from_ne_bytes([c[0], c[1]]), c[2], c[3], u32::from_ne_bytes([c[4], c[5], c[6], c[7]]))
            })
            .collect();
        let (mut pc, mut acc) = (0usize, 0u32);
        loop {
            let (code, jt, jf, k) = insns[pc];
            match code {
                BPF_LD_W_ABS => {
                    acc = match k {
                        OFF_NR => nr,
                        OFF_ARCH => arch,
                        OFF_ARGS0 => args[0],
                        OFF_ARGS1 => args[1],
                        OFF_ARGS2 => args[2],
                        OFF_ARGS3 => args[3],
                        other => panic!("unexpected load offset {other}"),
                    };
                    pc += 1;
                }
                BPF_ALU_AND_K => {
                    acc &= k;
                    pc += 1;
                }
                BPF_JEQ_K => pc += 1 + if acc == k { jt } else { jf } as usize,
                BPF_JGE_K => pc += 1 + if acc >= k { jt } else { jf } as usize,
                BPF_RET_K => return k,
                other => panic!("unexpected opcode {other:#x}"),
            }
        }
    }

    const ALLOW: u32 = SECCOMP_RET_ALLOW;
    const DENY: u32 = SECCOMP_RET_ERRNO | EPERM;
    const KILL: u32 = SECCOMP_RET_KILL_PROCESS;
    const ENOSYS_RET: u32 = SECCOMP_RET_ERRNO | ENOSYS;
    const NOTIFY: u32 = SECCOMP_RET_USER_NOTIF;
    const AF_NETLINK: u32 = 16;
    const SOCK_DGRAM: u32 = 2;
    const SOCK_NONBLOCK: u32 = 0o4000;
    const NR_READ: u32 = if cfg!(target_arch = "aarch64") { 63 } else { 0 };
    const NR_PTRACE: u32 = if cfg!(target_arch = "aarch64") { 117 } else { 101 };
    const NR_SOCKETPAIR: u32 = if cfg!(target_arch = "aarch64") { 199 } else { 53 };
    const SYS_SOCKET: u32 = if cfg!(target_arch = "aarch64") { 198 } else { 41 };

    fn every_policy() -> [SocketPolicy; 3] {
        [SocketPolicy::Unrestricted, SocketPolicy::NoSockets, SocketPolicy::IpStreamOnly]
    }

    #[test]
    fn every_policy_assembles() {
        assert!(filter_fits(), "a jump offset is one byte; the filter has outgrown it");
        for policy in every_policy() {
            assert!(filter_program_for(policy).is_some(), "{policy:?} did not assemble");
        }
    }

    #[test]
    fn every_policy_keeps_the_arch_check_and_the_deny_list() {
        for policy in every_policy() {
            let prog = filter_program_for(policy).unwrap();
            let arch = audit_arch();
            assert_eq!(run(&prog, arch ^ 1, NR_READ, 0, 0), KILL, "{policy:?}: a foreign ABI must be killed");
            assert_eq!(run(&prog, arch, NR_READ, 0, 0), ALLOW, "{policy:?}: read is ordinary");
            assert_eq!(run(&prog, arch, NR_PTRACE, 0, 0), DENY, "{policy:?}: ptrace stays denied");
            for (nr, name) in blocked_syscalls() {
                assert_eq!(run(&prog, arch, *nr, 0, 0), DENY, "{policy:?}: {name} must be denied");
            }
            if cfg!(target_arch = "x86_64") {
                assert_eq!(run(&prog, arch, X32_SYSCALL_BIT | NR_READ, 0, 0), KILL, "{policy:?}: x32 must be killed");
            }
        }
    }

    #[test]
    fn unrestricted_leaves_sockets_to_the_network_namespace() {
        let prog = filter_program_for(SocketPolicy::Unrestricted).unwrap();
        let arch = audit_arch();
        assert_eq!(run(&prog, arch, SYS_SOCKET, AF_UNIX, SOCK_STREAM), ALLOW);
        assert_eq!(run(&prog, arch, SYS_SOCKET, AF_INET, SOCK_STREAM), ALLOW);
    }

    #[test]
    fn no_sockets_refuses_every_family_but_keeps_socketpair() {
        let prog = filter_program_for(SocketPolicy::NoSockets).unwrap();
        let arch = audit_arch();
        for family in [AF_UNIX, AF_INET, AF_INET6, AF_NETLINK] {
            assert_eq!(run(&prog, arch, SYS_SOCKET, family, SOCK_STREAM), DENY, "family {family}");
        }
        assert_eq!(run(&prog, arch, NR_SOCKETPAIR, AF_UNIX, SOCK_STREAM), ALLOW);
    }

    #[test]
    fn ip_stream_only_allows_tcp_and_nothing_else() {
        let prog = filter_program_for(SocketPolicy::IpStreamOnly).unwrap();
        let arch = audit_arch();
        assert_eq!(run(&prog, arch, SYS_SOCKET, AF_INET, SOCK_STREAM), ALLOW);
        assert_eq!(run(&prog, arch, SYS_SOCKET, AF_INET6, SOCK_STREAM | SOCK_NONBLOCK), ALLOW);
        assert_eq!(run(&prog, arch, SYS_SOCKET, AF_INET, SOCK_DGRAM), DENY, "no UDP");
        assert_eq!(run(&prog, arch, SYS_SOCKET, AF_UNIX, SOCK_STREAM), DENY, "no unix sockets");
        assert_eq!(run(&prog, arch, SYS_SOCKET, AF_NETLINK, SOCK_DGRAM), DENY);
    }

    #[test]
    fn the_filter_denies_what_it_claims_to() {
        let names: Vec<&str> = blocked_syscalls().iter().map(|(_, n)| *n).collect();
        for must in ["ptrace", "unshare", "mount", "bpf", "io_uring_setup", "perf_event_open", "setsid", "setpgid",
            "pidfd_getfd", "fchownat"] {
            assert!(names.contains(&must), "{must} must be denied");
        }
        // No mode or owner call by descriptor is on the deny-list: shutil.copy2 needs them, and the supervisor decides.
        for allowed in ["fchmod", "fchown", "fchmodat", "fchmodat2", "chmod"] {
            assert!(!names.contains(&allowed), "{allowed} must NOT be denied (it is fd-based)");
        }
    }

    /// The chown-family numbers in the tables are this architecture's, and no chmod form nor `fchown` is among them.
    #[test]
    fn the_mode_and_owner_tables_match_the_c_library() {
        let by_name: std::collections::BTreeMap<&str, u32> = blocked_syscalls().iter().map(|(nr, n)| (*n, *nr)).collect();
        // Present on both arches.
        assert_eq!(by_name["fchownat"], libc::SYS_fchownat as u32);
        #[cfg(target_arch = "x86_64")]
        {
            assert_eq!(by_name["chown"], libc::SYS_chown as u32);
            assert_eq!(by_name["lchown"], libc::SYS_lchown as u32);
        }
        // The allowed fd-based numbers must not have slipped into the table.
        for (name, nr) in [("fchmod", libc::SYS_fchmod), ("fchmodat", libc::SYS_fchmodat)] {
            assert!(!by_name.values().any(|&n| n == nr as u32), "{name} must not be in the deny-list");
        }
        assert!(!by_name.values().any(|&n| n == 452), "fchmodat2 must not be in the deny-list");
        assert!(!by_name.values().any(|&nr| nr == libc::SYS_fchown as u32), "fchown must not be in the deny-list");
    }

    /// The numbers in the tables are the C library's numbers for these calls on this architecture: a wrong one denies
    /// some other call and leaves the named one open.
    #[test]
    fn the_tables_use_this_architectures_numbers() {
        let by_name: std::collections::BTreeMap<&str, u32> = blocked_syscalls().iter().map(|(nr, n)| (*n, *nr)).collect();
        for (name, nr) in [
            ("ptrace", libc::SYS_ptrace), ("unshare", libc::SYS_unshare), ("setns", libc::SYS_setns),
            ("setsid", libc::SYS_setsid), ("setpgid", libc::SYS_setpgid), ("pidfd_getfd", libc::SYS_pidfd_getfd),
            ("process_madvise", libc::SYS_process_madvise), ("process_vm_readv", libc::SYS_process_vm_readv),
            ("io_uring_setup", libc::SYS_io_uring_setup), ("keyctl", libc::SYS_keyctl),
        ] {
            assert_eq!(by_name[name], nr as u32, "{name}");
        }
        let n = numbers().unwrap();
        for (what, ours, theirs) in [
            ("socket", n.socket, libc::SYS_socket), ("socketpair", n.socketpair, libc::SYS_socketpair),
            ("clone", n.clone, libc::SYS_clone), ("clone3", n.clone3, libc::SYS_clone3), ("ioctl", n.ioctl, libc::SYS_ioctl),
            ("fcntl", n.fcntl, libc::SYS_fcntl), ("bind", n.bind, libc::SYS_bind), ("connect", n.connect, libc::SYS_connect),
            ("listen", n.listen, libc::SYS_listen), ("sendto", n.sendto, libc::SYS_sendto), ("sendmsg", n.sendmsg, libc::SYS_sendmsg),
            ("sendmmsg", n.sendmmsg, libc::SYS_sendmmsg), ("kill", n.kill, libc::SYS_kill), ("tkill", n.tkill, libc::SYS_tkill),
            ("tgkill", n.tgkill, libc::SYS_tgkill), ("rt_sigqueueinfo", n.rt_sigqueueinfo, libc::SYS_rt_sigqueueinfo),
            ("rt_tgsigqueueinfo", n.rt_tgsigqueueinfo, libc::SYS_rt_tgsigqueueinfo),
            ("pidfd_send_signal", n.pidfd_send_signal, libc::SYS_pidfd_send_signal),
        ] {
            assert_eq!(ours, theirs as u32, "{what}");
        }
        for (ours, theirs) in [
            (CLONE_NAMESPACE_FLAGS, (libc::CLONE_NEWNS | libc::CLONE_NEWCGROUP | libc::CLONE_NEWUTS | libc::CLONE_NEWIPC
                | libc::CLONE_NEWUSER | libc::CLONE_NEWPID | libc::CLONE_NEWNET) as u32),
            (TIOCSTI, libc::TIOCSTI as u32), (MSG_FASTOPEN, libc::MSG_FASTOPEN as u32), (F_SETOWN, libc::F_SETOWN as u32),
            // F_SETSIG (10) and F_SETOWN_EX (15) are not in libc; asm-generic/fcntl.h defines them.
        ] {
            assert_eq!(ours, theirs);
        }
    }

    /// A stand-in `protected` list for the signal guard: a pid, a process group (negative), the reaper.
    const PROTECTED: &[i32] = &[4242, -777, 99];

    fn every_filter() -> Vec<(SocketPolicy, Supervised)> {
        let mut all = Vec::new();
        for policy in every_policy() {
            for network in [false, true] {
                for signals in [false, true] {
                    for chmod in [false, true] {
                        all.push((policy, Supervised { network, signals, chmod }));
                    }
                }
            }
        }
        all
    }

    #[test]
    fn every_filter_assembles_and_keeps_the_deny_list() {
        let arch = audit_arch();
        for (policy, sup) in every_filter() {
            let prog = filter_program_with(policy, sup, PROTECTED).unwrap_or_else(|| panic!("{policy:?} {sup:?} did not assemble"));
            assert_eq!(run(&prog, arch ^ 1, NR_READ, 0, 0), KILL);
            assert_eq!(run(&prog, arch, NR_READ, 0, 0), ALLOW);
            for (nr, name) in blocked_syscalls() {
                assert_eq!(run(&prog, arch, *nr, 0, 0), DENY, "{policy:?} {sup:?}: {name} must be denied");
            }
        }
    }

    /// clone with a namespace flag is `unshare` by another door; plain clone (fork, threads, posix_spawn's vfork) is
    /// ordinary. clone3 hides its flags in memory, so it answers "no such call" and the C library falls back to clone.
    #[test]
    fn clone_may_not_make_namespaces_and_clone3_is_absent() {
        let n = numbers().unwrap();
        let arch = audit_arch();
        for (policy, sup) in every_filter() {
            let prog = filter_program_with(policy, sup, PROTECTED).unwrap();
            let fork_flags = libc::SIGCHLD as u32;
            let thread_flags = (libc::CLONE_VM | libc::CLONE_FS | libc::CLONE_FILES | libc::CLONE_SIGHAND | libc::CLONE_THREAD
                | libc::CLONE_SYSVSEM | libc::CLONE_SETTLS | libc::CLONE_PARENT_SETTID | libc::CLONE_CHILD_CLEARTID) as u32;
            let vfork_flags = (libc::CLONE_VM | libc::CLONE_VFORK) as u32 | libc::SIGCHLD as u32;
            for flags in [fork_flags, thread_flags, vfork_flags] {
                assert_eq!(run(&prog, arch, n.clone, flags, 0), ALLOW, "{flags:#x}");
            }
            for ns in [libc::CLONE_NEWUSER, libc::CLONE_NEWPID, libc::CLONE_NEWNET, libc::CLONE_NEWNS, libc::CLONE_NEWCGROUP] {
                assert_eq!(run(&prog, arch, n.clone, fork_flags | ns as u32, 0), DENY, "{ns:#x}");
            }
            assert_eq!(run(&prog, arch, n.clone3, 0, 0), ENOSYS_RET);
        }
    }

    #[test]
    fn no_typing_into_a_terminal() {
        let n = numbers().unwrap();
        let arch = audit_arch();
        for (policy, sup) in every_filter() {
            let prog = filter_program_with(policy, sup, PROTECTED).unwrap();
            assert_eq!(run(&prog, arch, n.ioctl, 0, TIOCSTI), DENY);
            assert_eq!(run(&prog, arch, n.ioctl, 0, TIOCLINUX), DENY);
            assert_eq!(run(&prog, arch, n.ioctl, 0, libc::TCGETS as u32), ALLOW, "isatty() is ordinary");
            assert_eq!(run(&prog, arch, n.ioctl, 0, libc::FIONBIO as u32), ALLOW);
        }
    }

    /// Only connected unix pairs where `socket()` is refused: a datagram pair can be aimed at any unix socket by path.
    #[test]
    fn socketpair_is_a_connected_unix_pair_only() {
        let arch = audit_arch();
        for policy in [SocketPolicy::NoSockets, SocketPolicy::IpStreamOnly] {
            let prog = filter_program_for(policy).unwrap();
            assert_eq!(run(&prog, arch, NR_SOCKETPAIR, AF_UNIX, SOCK_STREAM | SOCK_NONBLOCK), ALLOW);
            assert_eq!(run(&prog, arch, NR_SOCKETPAIR, AF_UNIX, SOCK_SEQPACKET), ALLOW);
            assert_eq!(run(&prog, arch, NR_SOCKETPAIR, AF_UNIX, SOCK_DGRAM), DENY);
            assert_eq!(run(&prog, arch, NR_SOCKETPAIR, AF_INET, SOCK_STREAM), DENY);
        }
    }

    #[test]
    fn tcp_fast_open_is_refused_where_tcp_is_allowed() {
        let n = numbers().unwrap();
        let arch = audit_arch();
        let prog = filter_program_for(SocketPolicy::IpStreamOnly).unwrap();
        assert_eq!(run_args(&prog, arch, n.sendto, [3, 0, 0, MSG_FASTOPEN]), DENY);
        assert_eq!(run_args(&prog, arch, n.sendmsg, [3, 0, MSG_FASTOPEN, 0]), DENY);
        assert_eq!(run_args(&prog, arch, n.sendmmsg, [3, 0, 0, MSG_FASTOPEN]), DENY);
        assert_eq!(run_args(&prog, arch, n.sendto, [3, 0, 0, libc::MSG_NOSIGNAL as u32]), ALLOW);
        assert_eq!(run_args(&prog, arch, n.sendmsg, [3, 0, 0, 0]), ALLOW);
    }

    /// bind, listen and connect go to the supervisor (NOTIFY) when the network is supervised: Landlock confines a
    /// connect's port, not its address, so connect was open to a learner port on any host.
    #[test]
    fn supervised_network_calls_go_to_the_supervisor() {
        let n = numbers().unwrap();
        let arch = audit_arch();
        let net = filter_program_with(SocketPolicy::IpStreamOnly, Supervised { network: true, ..Default::default() }, &[]).unwrap();
        for nr in [n.bind, n.listen, n.connect] {
            assert_eq!(run(&net, arch, nr, 3, 0), NOTIFY);
        }
        let plain = filter_program_for(SocketPolicy::IpStreamOnly).unwrap();
        assert_eq!(run(&plain, arch, n.bind, 3, 0), ALLOW, "unsupervised, Landlock alone decides");
        assert_eq!(run(&plain, arch, n.connect, 3, 0), ALLOW, "unsupervised, Landlock alone decides");
    }

    /// Setting or removing an extended attribute is refused under every policy (Landlock has no right for it, so it
    /// reached files outside the workspace); reading one is not.
    #[test]
    fn extended_attributes_cannot_be_set() {
        let arch = audit_arch();
        let by_name: std::collections::BTreeMap<&str, u32> = blocked_syscalls().iter().map(|(nr, n)| (*n, *nr)).collect();
        for (name, nr) in [
            ("setxattr", libc::SYS_setxattr), ("lsetxattr", libc::SYS_lsetxattr), ("fsetxattr", libc::SYS_fsetxattr),
            ("removexattr", libc::SYS_removexattr), ("lremovexattr", libc::SYS_lremovexattr),
            ("fremovexattr", libc::SYS_fremovexattr),
        ] {
            assert_eq!(by_name[name], nr as u32, "{name}");
        }
        assert_eq!(by_name["setxattrat"], 463);
        assert_eq!(by_name["removexattrat"], 466);
        for policy in every_policy() {
            let prog = filter_program_for(policy).unwrap();
            assert_eq!(run(&prog, arch, libc::SYS_setxattr as u32, 0, 0), DENY, "{policy:?}");
            assert_eq!(run(&prog, arch, libc::SYS_fsetxattr as u32, 3, 0), DENY, "{policy:?}");
            assert_eq!(run(&prog, arch, libc::SYS_getxattr as u32, 0, 0), ALLOW, "{policy:?}");
        }
    }

    /// A file's times go to the supervisor with its mode when chmod is supervised; the older x86_64 forms are ENOSYS.
    #[test]
    fn supervised_time_changes_go_to_the_supervisor() {
        let n = numbers().unwrap();
        let arch = audit_arch();
        assert_eq!(n.utimensat, libc::SYS_utimensat as u32);
        #[cfg(target_arch = "x86_64")]
        assert_eq!(n.legacy_utimes, &[libc::SYS_utime as u32, libc::SYS_utimes as u32, libc::SYS_futimesat as u32]);
        for policy in every_policy() {
            let prog = filter_program_with(policy, Supervised { chmod: true, ..Default::default() }, &[]).unwrap();
            assert_eq!(run(&prog, arch, n.utimensat, 3, 0), NOTIFY, "{policy:?}");
            for nr in n.legacy_utimes {
                assert_eq!(run(&prog, arch, *nr, 0, 0), ENOSYS_RET, "{policy:?} {nr}");
            }
            let off = filter_program_for(policy).unwrap();
            assert_eq!(run(&off, arch, n.utimensat, 3, 0), ALLOW, "{policy:?}: unsupervised, not refused");
        }
    }

    /// Every chmod, by path or by descriptor, and fchown go to the supervisor when chmod is supervised; chown by path
    /// stays refused outright, and nothing is routed when chmod is not supervised.
    #[test]
    fn supervised_mode_and_owner_changes_go_to_the_supervisor() {
        let n = numbers().unwrap();
        let arch = audit_arch();
        for policy in every_policy() {
            let prog = filter_program_with(policy, Supervised { chmod: true, ..Default::default() }, &[]).unwrap();
            for nr in n.chmod.into_iter().chain([n.fchmodat, n.fchmodat2, n.fchmod, n.fchown]) {
                assert_eq!(run(&prog, arch, nr, 3, 0o644), NOTIFY, "{policy:?} {nr}");
            }
            assert_eq!(run(&prog, arch, libc::SYS_fchownat as u32, 3, 0), DENY, "chown by path stays refused");
            let off = filter_program_for(policy).unwrap();
            assert_eq!(run(&off, arch, n.fchmodat, 3, 0o644), ALLOW, "{policy:?}: unsupervised chmod is not refused");
            assert_eq!(run(&off, arch, n.fchmod, 3, 0o644), ALLOW, "{policy:?}: unsupervised fchmod is not refused");
        }
        assert_eq!(n.fchmodat, libc::SYS_fchmodat as u32);
        assert_eq!(n.fchmod, libc::SYS_fchmod as u32);
        assert_eq!(n.fchown, libc::SYS_fchown as u32);
        #[cfg(target_arch = "x86_64")]
        assert_eq!(n.chmod, Some(libc::SYS_chmod as u32));
        #[cfg(target_arch = "aarch64")]
        assert_eq!(n.chmod, None);
    }

    /// SCTP and MPTCP sockets are SOCK_STREAM too, and Landlock's port rules govern TCP: only protocol 0 (the default,
    /// TCP for a stream) and IPPROTO_TCP are allowed.
    #[test]
    fn ip_stream_only_means_tcp() {
        let prog = filter_program_for(SocketPolicy::IpStreamOnly).unwrap();
        let arch = audit_arch();
        for proto in [0u32, 6] {
            assert_eq!(run_args(&prog, arch, SYS_SOCKET, [AF_INET, SOCK_STREAM, proto, 0]), ALLOW, "protocol {proto}");
            assert_eq!(run_args(&prog, arch, SYS_SOCKET, [AF_INET6, SOCK_STREAM, proto, 0]), ALLOW, "protocol {proto}");
        }
        for proto in [132u32 /* SCTP */, 262 /* MPTCP */, 17] {
            assert_eq!(run_args(&prog, arch, SYS_SOCKET, [AF_INET, SOCK_STREAM, proto, 0]), DENY, "protocol {proto}");
        }
    }

    /// The signal guard refuses pid -1 (the whole user) and every `protected` target (the app, its group as a negative
    /// pgid, the reaper), lets the caller's own group (pid 0) through, and hands every other target to the supervisor.
    /// This is the ABI < 6 path; from ABI 6 Landlock scopes signals and the guard is off.
    #[test]
    fn the_signal_guard_refuses_the_app_and_the_broadcast_and_spares_the_runs_own() {
        let n = numbers().unwrap();
        let arch = audit_arch();
        let sig = filter_program_signal_guarded(SocketPolicy::NoSockets, PROTECTED).unwrap();
        for nr in [n.kill, n.tkill, n.tgkill, n.rt_sigqueueinfo, n.rt_tgsigqueueinfo] {
            assert_eq!(run(&sig, arch, nr, 0, 15), ALLOW, "own process group");
            assert_eq!(run(&sig, arch, nr, (-1i32) as u32, 15), DENY, "the broadcast pid -1");
            for &t in PROTECTED {
                assert_eq!(run(&sig, arch, nr, t as u32, 15), DENY, "protected target {t}");
            }
            // Any other target is the supervisor's to decide: the caller itself, a process of the run, or refused.
            assert_eq!(run(&sig, arch, nr, 31337, 15), NOTIFY, "an ordinary target goes to the supervisor");
            assert_eq!(run(&sig, arch, nr, (-31337i32) as u32, 15), NOTIFY, "so does another group");
        }
        assert_eq!(run(&sig, arch, n.pidfd_send_signal, 3, 9), DENY);
        assert_eq!(run(&sig, arch, n.fcntl, 3, F_SETOWN), DENY);
        assert_eq!(run(&sig, arch, n.fcntl, 3, F_SETSIG), DENY);
        assert_eq!(run(&sig, arch, n.fcntl, 3, F_SETOWN_EX), DENY);
        assert_eq!(run(&sig, arch, n.fcntl, 3, libc::F_GETFL as u32), ALLOW);
        assert_eq!(run(&sig, arch, n.ioctl, 3, FIOSETOWN), DENY);

        // With the guard off, signals are left to Landlock (ABI 6) and nothing here refuses them.
        let unsupervised = filter_program_for(SocketPolicy::NoSockets).unwrap();
        assert_eq!(run(&unsupervised, arch, n.kill, 4242, 15), ALLOW, "no guard: signals are Landlock's from ABI 6");
    }

    /// A long protected list (the app's helper processes are part of it) still assembles, and every entry, the first
    /// and the last, is refused: the signal rules return locally, so their length cannot push a jump out of range.
    #[test]
    fn a_long_protected_list_assembles_and_is_refused_in_full() {
        let n = numbers().unwrap();
        let arch = audit_arch();
        let long: Vec<i32> = (0..96).map(|i| 50_000 + i).chain([-4242]).collect();
        for (policy, _) in every_filter() {
            let prog = filter_program_with(policy, Supervised { signals: true, network: true, chmod: true }, &long)
                .unwrap_or_else(|| panic!("{policy:?}: a 97-entry protected list must assemble"));
            assert!(prog.len() / 8 <= 4096);
            for nr in [n.kill, n.tkill, n.tgkill, n.rt_sigqueueinfo, n.rt_tgsigqueueinfo] {
                for &t in &long {
                    assert_eq!(run(&prog, arch, nr, t as u32, 15), DENY, "{policy:?} {nr} protected {t}");
                }
                assert_eq!(run(&prog, arch, nr, 0, 15), ALLOW);
                assert_eq!(run(&prog, arch, nr, u32::MAX, 15), DENY);
                assert_eq!(run(&prog, arch, nr, 31337, 15), NOTIFY);
            }
            for (nr, name) in blocked_syscalls() {
                assert_eq!(run(&prog, arch, *nr, 0, 0), DENY, "{policy:?}: {name} must be denied after a long list");
            }
            assert_eq!(run(&prog, arch ^ 1, NR_READ, 0, 0), KILL);
            assert_eq!(run(&prog, arch, NR_READ, 0, 0), ALLOW);
        }
    }

    /// The pre-exec code states the program's length exactly as a u16 count of 8-byte instructions; the kernel takes
    /// at most 4,096 of them.
    #[test]
    fn every_filter_is_whole_instructions_within_the_kernels_limit() {
        for policy in [SocketPolicy::NoSockets, SocketPolicy::IpStreamOnly, SocketPolicy::Unrestricted] {
            if let Some(prog) = filter_program_for(policy) {
                assert_eq!(prog.len() % 8, 0);
                assert!(prog.len() / 8 <= 4096, "{} instructions", prog.len() / 8);
            }
        }
    }

    #[test]
    fn memfd_carries_the_program_and_is_rewound() {
        let fd = filter_memfd().unwrap().expect("a filter on this arch");
        let mut buf = vec![0u8; filter_program().unwrap().len()];
        // SAFETY: test only; `buf` is valid for `buf.len()` bytes and the fd is open for the call.
        let n = unsafe {
            libc::read(
                std::os::fd::AsRawFd::as_raw_fd(&fd),
                buf.as_mut_ptr() as *mut libc::c_void,
                buf.len(),
            )
        };
        assert_eq!(n as usize, buf.len());
        assert_eq!(buf, filter_program().unwrap());
    }
}
