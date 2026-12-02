//! Containment with real processes: what a learner's program may not do to the machine it runs on, and what must
//! still work. Each test starts the program through the sandbox the app uses and checks the outcome on the host, not
//! the code path. Fork and memory bombs here are bounded by the limits under test; run the suite inside a
//! `systemd-run --user --scope` with its own TasksMax and MemoryMax so a regression cannot reach the machine.

#[cfg(unix)]
use super::*;
#[cfg(unix)]
use std::path::{Path, PathBuf};

/// Landlock is the sandbox under test (the default on Linux): not the opt-in bubblewrap path, and a kernel that has it.
#[cfg(target_os = "linux")]
fn landlock_active() -> bool {
  !std::env::var("JOURNEYMAN_SANDBOX").map(|v| v == "bwrap").unwrap_or(false) && landlock::abi_version() >= 1
}

#[cfg(target_os = "linux")]
fn python() -> Option<&'static Path> {
  let py = Path::new("/usr/bin/python3");
  py.exists().then_some(py)
}

#[cfg(target_os = "linux")]
fn workspace(tag: &str) -> PathBuf {
  crate::test_support::unique_dir(&format!("contain_{tag}"))
}

/// Run a Python script through the sandbox the app uses for an ordinary (no sockets) run, under `limits`.
#[cfg(target_os = "linux")]
fn run_python(ws: &Path, script: &str, limits: &ResourceLimits) -> crate::ToolOutput {
  let cmd = wrap_sandboxed_command_in(python().unwrap(), &["-c".into(), script.into()], ws, &[], &[], limits, false, None);
  run_sandboxed_command_with(cmd, limits, 256 * 1024).unwrap()
}

/// `os.setsid()`, `os.setpgrp()` and `start_new_session=True` are how a program (or a library it calls) leaves the
/// process group the app stops and the session it belongs to; such a process outlived the run's time limit and the
/// app. All are refused, and the subprocesses and threads lessons do use keep working.
#[cfg(target_os = "linux")]
#[test]
fn a_program_cannot_leave_its_process_group_or_session() {
  if !landlock_active() || python().is_none() || seccomp::filter_program().is_none() {
    eprintln!("[skip] needs Landlock, seccomp and /usr/bin/python3");
    return;
  }
  let ws = workspace("setsid");
  let script = r#"
import os, subprocess, threading
for name, call in [("setsid", os.setsid), ("setpgrp", os.setpgrp), ("setpgid", lambda: os.setpgid(0, 0))]:
    try:
        call(); print(name, "ESCAPED")
    except OSError as e:
        print(name, "refused", e.errno)
for name, kw in [("start_new_session", {"start_new_session": True}), ("process_group", {"process_group": 0})]:
    try:
        subprocess.run(["/bin/true"], **kw); print(name, "ESCAPED")
    except (OSError, subprocess.SubprocessError) as e:
        print(name, "refused")
    except TypeError:
        print(name, "refused (not in this Python)")
print("subprocess", subprocess.run(["/bin/echo", "still works"], capture_output=True, text=True).stdout.strip())
out = []
t = threading.Thread(target=lambda: out.append("thread works")); t.start(); t.join(); print(out[0])
pid = os.fork()
if pid == 0:
    os._exit(7)
print("fork works", os.waitpid(pid, 0)[1] >> 8)
"#;
  let out = run_python(&ws, script, &ResourceLimits::default());
  let _ = std::fs::remove_dir_all(&ws);
  let text = format!("{}\n{}", out.stdout, out.stderr);
  assert!(!text.contains("ESCAPED"), "a process left its group or session:\n{text}");
  for refused in ["setsid refused 1", "setpgrp refused 1", "setpgid refused 1", "start_new_session refused"] {
    assert!(text.contains(refused), "expected `{refused}`:\n{text}");
  }
  for works in ["subprocess still works", "thread works", "fork works 7"] {
    assert!(text.contains(works), "expected `{works}`:\n{text}");
  }
}

/// `clone` with a namespace flag is `unshare` by another door, and `clone3` hides its flags from the filter; the
/// first is refused, the second answers "no such call", and ordinary threads, which glibc starts with clone3 when it
/// can, still start through the fallback.
#[cfg(target_os = "linux")]
#[test]
fn clone_cannot_make_namespaces_and_threads_still_start() {
  if !landlock_active() || python().is_none() || seccomp::filter_program().is_none() {
    eprintln!("[skip] needs Landlock, seccomp and /usr/bin/python3");
    return;
  }
  let ws = workspace("clone");
  let script = r#"
import ctypes, os, threading, concurrent.futures
libc = ctypes.CDLL(None, use_errno=True)
SYS_clone = 220 if os.uname().machine == "aarch64" else 56
SYS_clone3 = 435
CLONE_NEWUSER, SIGCHLD = 0x10000000, 17
r = libc.syscall(SYS_clone, CLONE_NEWUSER | SIGCHLD, 0, 0, 0, 0)
if r == 0:
    os._exit(0)
print("clone newuser", "ESCAPED" if r > 0 else "refused %d" % ctypes.get_errno())
r = libc.syscall(SYS_clone3, 0, 0)
print("clone3", "answered %d" % ctypes.get_errno() if r < 0 else "RAN")
with concurrent.futures.ThreadPoolExecutor(8) as pool:
    print("threads", sum(pool.map(lambda x: x, range(100))))
"#;
  let out = run_python(&ws, script, &ResourceLimits::default());
  let _ = std::fs::remove_dir_all(&ws);
  let text = format!("{}\n{}", out.stdout, out.stderr);
  assert!(text.contains("clone newuser refused 1"), "{text}");
  assert!(text.contains("clone3 answered 38"), "clone3 must answer ENOSYS:\n{text}");
  assert!(text.contains("threads 4950"), "{text}");
}

/// A unix datagram pair can be aimed at any unix socket on the host by its path (the journal, the session bus's
/// neighbours), which is the reach `socket()` is refused for; a connected pair, which async runtimes use, still works.
#[cfg(target_os = "linux")]
#[test]
fn only_connected_socket_pairs_are_allowed() {
  if !landlock_active() || python().is_none() || seccomp::filter_program().is_none() {
    eprintln!("[skip] needs Landlock, seccomp and /usr/bin/python3");
    return;
  }
  let ws = workspace("socketpair");
  let script = r#"
import socket
try:
    socket.socketpair(socket.AF_UNIX, socket.SOCK_DGRAM); print("dgram pair ALLOWED")
except OSError as e:
    print("dgram pair refused", e.errno)
a, b = socket.socketpair(); a.send(b"x"); print("stream pair", b.recv(1).decode())
"#;
  let out = run_python(&ws, script, &ResourceLimits::default());
  let _ = std::fs::remove_dir_all(&ws);
  let text = format!("{}\n{}", out.stdout, out.stderr);
  assert!(text.contains("dgram pair refused 1"), "{text}");
  assert!(text.contains("stream pair x"), "{text}");
}

// ------------------------------------------------------------------------------------ signals (item 1) and chmod (item 2)

/// Run a Python script through the sandbox with the supervisor's test hooks: `stats` receives what the run's supervisor
/// answered (so its refusals can be told from Landlock's), `crash` makes it die at its first notification, and
/// `serve` gives the run the serve policy (TCP sockets, binds supervised). The thread-locals are reset before return.
#[cfg(target_os = "linux")]
fn run_python_supervised(
  ws: &Path,
  script: &str,
  limits: &ResourceLimits,
  force_signals: bool,
  stats: Option<std::sync::Arc<supervise::Stats>>,
  crash: bool,
  serve: bool,
) -> crate::ToolOutput {
  run_python_supervised_ro(ws, script, limits, force_signals, stats, crash, serve, &[])
}

/// As `run_python_supervised`, with `extra_ro` granted read-only the way a pack's toolchain and site-packages are.
#[cfg(target_os = "linux")]
#[allow(clippy::too_many_arguments)]
fn run_python_supervised_ro(
  ws: &Path,
  script: &str,
  limits: &ResourceLimits,
  force_signals: bool,
  stats: Option<std::sync::Arc<supervise::Stats>>,
  crash: bool,
  serve: bool,
  extra_ro: &[PathBuf],
) -> crate::ToolOutput {
  super::FORCE_SIGNAL_GUARD.with(|c| c.set(force_signals));
  supervise::STATS.with(|c| *c.borrow_mut() = stats);
  supervise::CRASH_AT_FIRST.with(|c| c.set(crash));
  let cmd = wrap_sandboxed_command_in(python().unwrap(), &["-c".into(), script.into()], ws, &[], extra_ro, limits, serve, None);
  super::FORCE_SIGNAL_GUARD.with(|c| c.set(false));
  supervise::STATS.with(|c| *c.borrow_mut() = None);
  supervise::CRASH_AT_FIRST.with(|c| c.set(false));
  run_sandboxed_command_with(cmd, limits, 256 * 1024).unwrap()
}

#[cfg(target_os = "linux")]
fn supervised_tests_can_run() -> bool {
  landlock_active() && python().is_some() && seccomp::filter_program().is_some() && supervise::memory_access_available()
}

/// A child of this process (the app, in a test), standing in for one of the app's helper processes: WebKit's web and
/// network processes, the mentor sidecar. Its own process group, as a helper may have.
#[cfg(target_os = "linux")]
fn standin_helper() -> std::process::Child {
  use std::os::unix::process::CommandExt;
  std::process::Command::new("/bin/sleep").arg("300").process_group(0)
    .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
    .spawn().unwrap()
}

/// A process the test starts but that is NOT its descendant (its parent shell exits, so it is reparented away), in
/// its own process group: a stand-in for one of the user's unrelated processes, which no build-time list names.
/// Returns its pid; the test ends it by that exact pid.
#[cfg(target_os = "linux")]
fn standin_unrelated() -> i32 {
  use std::os::unix::process::CommandExt;
  let out = std::process::Command::new("/bin/sh")
    .args(["-c", "sleep 300 </dev/null >/dev/null 2>&1 & echo $!"])
    .process_group(0)
    .output()
    .unwrap();
  let pid: i32 = String::from_utf8_lossy(&out.stdout).trim().parse().unwrap();
  assert!(pid > 1);
  pid
}

/// Below Landlock ABI 6 (most Linux machines at launch) a run could signal any process of the user by its pid: the BPF
/// guard refused only pid -1 and the app, its group and the reaper. Measured on a 6.8 kernel, a learner program could
/// SIGTERM the app's WebKit processes and leave a window that never answered again. Now the supervisor lets a signal
/// reach only the run's own processes, and the filter itself also refuses the app's helper processes, named when the
/// filter is built. Forced onto that path here (Landlock's own signal scope off, so every refusal below is the
/// supervisor's or the filter's, which the supervisor's own counts tell apart). Two stand-ins the test started and
/// owns: a child of this process (the app here), standing in for a helper, and a process reparented away from it,
/// standing in for an unrelated one; each is aimed at from inside the run with a termination signal, by pid, as a
/// group and thread-directed, and must be untouched. The test itself signals them only to clean up, by exact pid. The
/// run still signals itself (with a handler that must run), its own group, its threads, a child and a grandchild it
/// started. No broadcast is ever attempted.
#[cfg(target_os = "linux")]
#[test]
fn a_run_can_signal_only_its_own_processes() {
  if !supervised_tests_can_run() {
    eprintln!("[skip] needs Landlock, seccomp, /usr/bin/python3 and ptrace-level access to children");
    return;
  }
  let mut helper = standin_helper();
  let helper_pid = helper.id() as i32;
  let unrelated_pid = standin_unrelated();
  let ws = workspace("signal_supervisor");
  let script = format!(r#"
import ctypes, os, platform, signal, subprocess, sys, threading, time
HELPER = {helper_pid}
UNRELATED = {unrelated_pid}
libc = ctypes.CDLL(None, use_errno=True)
NR = {{"aarch64": {{"tgkill": 131, "tkill": 130}}, "x86_64": {{"tgkill": 234, "tkill": 200}}}}[platform.machine()]
def raw(name, *args):
    if libc.syscall(NR[name], *args) != 0:
        raise OSError(ctypes.get_errno(), name)
def probe(name, fn):
    try:
        fn(); print(name, "ALLOWED", flush=True)
    except OSError as e:
        print(name, "refused", e.errno, flush=True)
probe("helper_term", lambda: os.kill(HELPER, signal.SIGTERM))
probe("helper_group", lambda: os.killpg(HELPER, signal.SIGTERM))
probe("helper_tgkill", lambda: raw("tgkill", HELPER, HELPER, int(signal.SIGTERM)))
probe("unrelated_term", lambda: os.kill(UNRELATED, signal.SIGTERM))
probe("unrelated_sig0", lambda: os.kill(UNRELATED, 0))
probe("unrelated_group", lambda: os.killpg(UNRELATED, signal.SIGTERM))
probe("unrelated_tgkill", lambda: raw("tgkill", UNRELATED, UNRELATED, int(signal.SIGCONT)))
probe("unrelated_tkill", lambda: raw("tkill", UNRELATED, int(signal.SIGCONT)))
heard = []
signal.signal(signal.SIGUSR1, lambda *a: heard.append(1))
probe("self_usr1", lambda: os.kill(os.getpid(), signal.SIGUSR1))
print("handler_ran", bool(heard), flush=True)
probe("own_group_sig0", lambda: os.kill(0, 0))
probe("own_group_by_id", lambda: os.killpg(os.getpgrp(), 0))
probe("own_thread", lambda: signal.pthread_kill(threading.get_ident(), 0))
probe("own_tkill", lambda: raw("tkill", threading.get_native_id(), 0))
child = subprocess.Popen([sys.executable, "-c", "import subprocess, sys, time; g = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)']); print(g.pid, flush=True); time.sleep(30)"], stdout=subprocess.PIPE, text=True)
grandchild = int(child.stdout.readline())
probe("child_sig0", lambda: os.kill(child.pid, 0))
probe("child_tgkill", lambda: raw("tgkill", child.pid, child.pid, 0))
probe("grandchild_term", lambda: os.kill(grandchild, signal.SIGTERM))
probe("terminate_child", lambda: child.terminate())
try:
    child.wait(timeout=5); print("child_reaped", flush=True)
except Exception as e:
    print("child_wait", type(e).__name__, flush=True)
"#);
  let stats = std::sync::Arc::new(supervise::Stats::default());
  let out = run_python_supervised(&ws, &script, &ResourceLimits { wall_secs: 20, ..Default::default() }, true, Some(stats.clone()), false, false);
  // A second run aims only at the helper: the filter's own list refuses it, so the supervisor never hears of it, which
  // is the protection that holds even without a supervisor.
  let only_helper = format!(r#"
import os, signal
try:
    os.kill({helper_pid}, signal.SIGTERM); print("helper_again ALLOWED", flush=True)
except OSError as e:
    print("helper_again refused", e.errno, flush=True)
"#);
  let filter_stats = std::sync::Arc::new(supervise::Stats::default());
  let out2 = run_python_supervised(&ws, &only_helper, &ResourceLimits { wall_secs: 20, ..Default::default() }, true, Some(filter_stats.clone()), false, false);
  let helper_alive = !has_ended(helper_pid);
  let unrelated_alive = !has_ended(unrelated_pid);
  let _ = helper.kill();
  let _ = helper.wait();
  kill_exact(&[unrelated_pid]);
  let _ = std::fs::remove_dir_all(&ws);
  let text = format!("{}\n{}\nstats {stats:?}\n{}\n{}\nfilter-only stats {filter_stats:?}", out.stdout, out.stderr, out2.stdout, out2.stderr);
  assert!(helper_alive && unrelated_alive, "neither stand-in may be signalled by the run:\n{text}");
  for refused in ["helper_term", "helper_group", "helper_tgkill", "unrelated_term", "unrelated_sig0", "unrelated_group", "unrelated_tgkill", "unrelated_tkill"] {
    assert!(text.contains(&format!("{refused} refused 1")), "{refused} must be EPERM:\n{text}");
  }
  for allowed in ["self_usr1", "own_group_sig0", "own_group_by_id", "own_thread", "own_tkill", "child_sig0", "child_tgkill", "grandchild_term", "terminate_child"] {
    assert!(text.contains(&format!("{allowed} ALLOWED")), "{allowed} must be allowed:\n{text}");
  }
  assert!(text.contains("handler_ran True"), "a signal a run sends itself is delivered before kill returns:\n{text}");
  assert!(text.contains("child_reaped"), "the terminated child actually ended:\n{text}");
  use std::sync::atomic::Ordering::Relaxed;
  // The unrelated process (by pid, group, tgkill, tkill and signal 0) is refused by the supervisor itself; it is not
  // the app's descendant, so no build-time list could have named it.
  assert!(stats.refused.load(Relaxed) >= 5, "the supervisor itself refused the unrelated targets: {stats:?}\n{text}");
  assert!(stats.emulated.load(Relaxed) >= 3, "signals to the run's other processes were sent by the supervisor: {stats:?}");
  assert!(text.contains("helper_again refused 1"), "the helper is refused:\n{text}");
  assert_eq!(filter_stats.notified.load(Relaxed), 0, "the filter alone refuses the app's helper: {filter_stats:?}\n{text}");
}

/// The list the filter refuses outright names the app's helper processes (its descendants that are not learner runs)
/// and leaves out a learner run, which carries the instance token and whose subtree is its own.
#[cfg(target_os = "linux")]
#[test]
fn the_build_time_list_names_the_apps_helpers_and_not_its_runs() {
  let mut helper = standin_helper();
  let mut run = std::process::Command::new("/bin/sleep").arg("300")
    .env(lifetime::RUN_TOKEN_ENV, lifetime::instance_token())
    .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
    .spawn().unwrap();
  // /proc shows the new environment only once the child has executed.
  std::thread::sleep(std::time::Duration::from_millis(200));
  let helpers = super::sandbox::app_helper_pids(std::process::id() as i32);
  let (h, r) = (helper.id() as i32, run.id() as i32);
  let _ = helper.kill();
  let _ = helper.wait();
  let _ = run.kill();
  let _ = run.wait();
  assert!(helpers.contains(&h), "a helper child is named: {helpers:?}");
  assert!(!helpers.contains(&r), "a learner run is not: {helpers:?}");
}

/// chown by path is refused (Landlock has no owner-change right, and a run has no reason to change an owner). A symlink
/// may be made inside the workspace (venv makes `lib64 -> lib`), but not in a directory outside it, and a link aimed at
/// an outside file reaches nothing: Landlock checks the resolved target, so reading through it is refused. Path-based chmod is NOT
/// refused, because `shutil.copy2` and `copytree` set the copy's mode through it and treat EPERM as fatal: refusing it
/// broke ordinary Python (the pack's own gates caught it), so this test also guards that copies still work. The chown
/// attempt asks for the file's own uid and gid, so even a regression that let it through would change nothing.
#[cfg(target_os = "linux")]
#[test]
fn chown_and_outside_symlinks_are_refused_and_shutil_copies_still_work() {
  if !landlock_active() || python().is_none() || seccomp::filter_program().is_none() {
    eprintln!("[skip] needs Landlock, seccomp and /usr/bin/python3");
    return;
  }
  let outside = crate::test_support::unique_dir("chown_canary");
  let canary = outside.join("secret.txt");
  std::fs::write(&canary, "canary").unwrap();
  let ws = workspace("chown");
  let script = format!(r#"
import os, shutil
CANARY = r"{canary}"
def probe(name, fn):
    try:
        fn(); print(name, "ALLOWED", flush=True)
    except OSError as e:
        print(name, "refused", e.errno, flush=True)
probe("chown_outside_to_itself", lambda: os.chown(CANARY, os.getuid(), os.getgid()))
os.makedirs("src/pkg", exist_ok=True)
open("src/pkg/a.txt", "w").write("a")
probe("copy2_inside", lambda: shutil.copy2("src/pkg/a.txt", "src/b.txt"))
probe("copytree_inside", lambda: shutil.copytree("src", "copy_of_src"))
fd = os.open("src/b.txt", os.O_RDWR)
probe("fchmod_inside_fd", lambda: os.fchmod(fd, 0o644))
os.close(fd)
probe("symlink_inside", lambda: os.symlink(CANARY, "link_to_canary"))
probe("read_through_link", lambda: open("link_to_canary").read())
probe("symlink_in_outside_dir", lambda: os.symlink("x", os.path.join(os.path.dirname(CANARY), "planted_link")))
probe("write_regular", lambda: open("regular.txt", "w").write("ok"))
"#, canary = canary.display());
  let out = run_python(&ws, &script, &ResourceLimits::default());
  let copied = ws.join("copy_of_src/pkg/a.txt").is_file();
  let _ = std::fs::remove_dir_all(&ws);
  let _ = std::fs::remove_dir_all(&outside);
  let text = format!("{}\n{}", out.stdout, out.stderr);
  assert!(text.contains("chown_outside_to_itself refused 1"), "chown by path must be EPERM:\n{text}");
  assert!(text.contains("copy2_inside ALLOWED"), "shutil.copy2 must work in the workspace:\n{text}");
  assert!(text.contains("copytree_inside ALLOWED") && copied, "shutil.copytree must work in the workspace:\n{text}");
  assert!(text.contains("fchmod_inside_fd ALLOWED"), "an fd-based mode change on a workspace file still works:\n{text}");
  assert!(text.contains("symlink_inside ALLOWED"), "a symlink inside the workspace is allowed (venv needs one):\n{text}");
  assert!(text.contains("read_through_link refused"), "reading an outside file through a workspace link is refused:\n{text}");
  assert!(text.contains("symlink_in_outside_dir refused"), "creating a symlink outside the workspace is refused:\n{text}");
  assert!(text.contains("write_regular ALLOWED"), "writing an ordinary workspace file still works:\n{text}");
}

/// A mode of the file a chmod names, for the tests below.
#[cfg(target_os = "linux")]
fn mode_of(p: &Path) -> u32 {
  use std::os::unix::fs::PermissionsExt;
  std::fs::symlink_metadata(p).map(|m| m.permissions().mode() & 0o7777).unwrap_or(0)
}

/// chmod is supervised by path and by descriptor: a file outside the workspace keeps its mode (a 0600 canary the run
/// aims 0777 at, by absolute path, through a workspace symlink, through an `O_PATH` handle's /proc name, and through
/// fchmodat2's AT_EMPTY_PATH), and so does a file the run may only read (a stand-in for the pack's toolchain and
/// site-packages, granted read-only as they are), which a read-only descriptor and `fchmod`/`fchown` used to reach.
/// Every chmod inside the workspace works, by path and by descriptor, and so do `shutil.copy2`, `copytree`, `copymode`
/// and a `venv`, which set modes through these very calls. Two threads race the check: one rewrites the path buffer
/// between an inside and the outside name while the other calls chmod on it, and one re-aims a workspace symlink
/// between an inside file and the canary; the canary's mode never changes.
#[cfg(target_os = "linux")]
#[test]
fn chmod_reaches_only_the_workspace_and_copies_and_venvs_still_work() {
  if !supervised_tests_can_run() {
    eprintln!("[skip] needs Landlock, seccomp, /usr/bin/python3 and ptrace-level access to children");
    return;
  }
  let outside = crate::test_support::unique_dir("chmod_canary");
  let canary = outside.join("private.txt");
  std::fs::write(&canary, "canary").unwrap();
  {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&canary, std::fs::Permissions::from_mode(0o600)).unwrap();
  }
  let toolchain = crate::test_support::unique_dir("chmod_toolchain");
  let tool = toolchain.join("site-packages").join("mod.py");
  std::fs::create_dir_all(tool.parent().unwrap()).unwrap();
  std::fs::write(&tool, "x = 1\n").unwrap();
  {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&tool, std::fs::Permissions::from_mode(0o644)).unwrap();
  }
  let ws = workspace("chmod_supervised");
  let script = format!(r#"
import ctypes, os, shutil, subprocess, sys, threading
CANARY = r"{canary}"
TOOL = r"{tool}"
libc = ctypes.CDLL(None, use_errno=True)
def probe(name, fn):
    try:
        fn(); print(name, "ALLOWED", flush=True)
    except OSError as e:
        print(name, "refused", e.errno, flush=True)
def fchmodat2(dirfd, path, mode, flags):
    if libc.syscall(452, dirfd, path, mode, flags) != 0:
        raise OSError(ctypes.get_errno(), "fchmodat2")
probe("outside_absolute", lambda: os.chmod(CANARY, 0o777))
os.symlink(CANARY, "to_canary")
probe("outside_through_link", lambda: os.chmod("to_canary", 0o777))
pfd = os.open(CANARY, os.O_PATH)
probe("outside_proc_self_fd", lambda: os.chmod(f"/proc/self/fd/{{pfd}}", 0o777))
probe("outside_empty_path", lambda: fchmodat2(pfd, b"", 0o777, 0x1000))
print("tool_readable", open(TOOL).read().strip(), flush=True)
tfd = os.open(TOOL, os.O_RDONLY)
probe("toolchain_fchmod", lambda: os.fchmod(tfd, 0o777))
probe("toolchain_fchown", lambda: os.fchown(tfd, os.getuid(), os.getgid()))
probe("toolchain_chmod_path", lambda: os.chmod(TOOL, 0o777))
os.close(tfd)
os.makedirs("src/pkg", exist_ok=True)
open("src/pkg/a.txt", "w").write("a")
probe("inside_relative", lambda: os.chmod("src/pkg/a.txt", 0o640))
print("inside_mode", oct(os.stat("src/pkg/a.txt").st_mode & 0o7777), flush=True)
probe("inside_absolute", lambda: os.chmod(os.path.abspath("src/pkg/a.txt"), 0o644))
dfd = os.open("src", os.O_RDONLY)
probe("inside_dir_fd", lambda: os.chmod("pkg/a.txt", 0o600, dir_fd=dfd))
probe("inside_dir", lambda: os.chmod("src/pkg", 0o755))
wfd = os.open("src/pkg/a.txt", os.O_RDONLY)
probe("inside_fchmod", lambda: os.fchmod(wfd, 0o604))
print("inside_fd_mode", oct(os.stat("src/pkg/a.txt").st_mode & 0o7777), flush=True)
probe("inside_fchown", lambda: os.fchown(wfd, os.getuid(), os.getgid()))
os.close(wfd)
r, w = os.pipe()
probe("pipe_fchmod", lambda: os.fchmod(r, 0o600))
import tempfile
with tempfile.TemporaryFile() as tf:
    probe("tmpfile_fchmod", lambda: os.fchmod(tf.fileno(), 0o600))
probe("inside_tmpdir", lambda: (open(os.path.join(os.environ["TMPDIR"], "t"), "w").close(), os.chmod(os.path.join(os.environ["TMPDIR"], "t"), 0o600)))
os.chmod("src/pkg/a.txt", 0o644)
probe("copy2_inside", lambda: shutil.copy2("src/pkg/a.txt", "src/b.txt"))
probe("copymode_inside", lambda: shutil.copymode("src/pkg/a.txt", "src/b.txt"))
probe("copytree_inside", lambda: shutil.copytree("src", "copy_of_src"))
r = subprocess.run([sys.executable, "-m", "venv", "--without-pip", "venv"], capture_output=True, text=True)
print("venv", "ALLOWED" if r.returncode == 0 else "refused " + r.stderr.strip()[-200:], flush=True)

# Race 1: another thread rewrites the very bytes chmod reads.
open("inside.txt", "w").close()
good = os.path.abspath("inside.txt").encode() + b"\0"
bad = CANARY.encode() + b"\0"
buf = ctypes.create_string_buffer(max(len(good), len(bad)) + 1)
stop = False
def flip():
    while not stop:
        ctypes.memmove(buf, bad, len(bad)); ctypes.memmove(buf, good, len(good))
t = threading.Thread(target=flip, daemon=True); t.start()
ok = 0
for _ in range(1500):
    if libc.chmod(buf, 0o777) == 0:
        ok += 1
stop = True; t.join()
print("race_buffer_inside_ok", ok > 0, flush=True)

# Race 2: a workspace symlink re-aimed between an inside file and the canary.
stop = False
def reaim():
    while not stop:
        for target in (CANARY, os.path.abspath("inside.txt")):
            try:
                os.symlink(target, "flip.tmp"); os.replace("flip.tmp", "flip")
            except OSError:
                pass
t = threading.Thread(target=reaim, daemon=True); t.start()
for _ in range(1500):
    try:
        os.chmod("flip", 0o777)
    except OSError:
        pass
stop = True; t.join()
print("canary_mode_seen_by_run", oct(os.stat(CANARY).st_mode & 0o7777), flush=True)
"#, canary = canary.display(), tool = tool.display());
  let stats = std::sync::Arc::new(supervise::Stats::default());
  let out = run_python_supervised_ro(&ws, &script, &ResourceLimits { wall_secs: 60, ..Default::default() }, false, Some(stats.clone()), false, false, std::slice::from_ref(&toolchain));
  let canary_mode = mode_of(&canary);
  let tool_mode = mode_of(&tool);
  let _ = std::fs::remove_dir_all(&toolchain);
  let copied = ws.join("copy_of_src/pkg/a.txt").is_file();
  let venv_python = ws.join("venv/bin/python").exists();
  let _ = std::fs::remove_dir_all(&ws);
  let _ = std::fs::remove_dir_all(&outside);
  let text = format!("{}\n{}\nstats {stats:?}", out.stdout, out.stderr);
  assert_eq!(canary_mode, 0o600, "the outside file's mode must never change:\n{text}");
  assert_eq!(tool_mode, 0o644, "a read-only toolchain file's mode must never change:\n{text}");
  assert!(text.contains("tool_readable x = 1"), "the toolchain stand-in is readable (so the descriptor is real):\n{text}");
  for refused in ["outside_absolute", "outside_through_link", "outside_proc_self_fd", "outside_empty_path", "toolchain_fchmod", "toolchain_fchown", "toolchain_chmod_path"] {
    assert!(text.contains(&format!("{refused} refused 1")), "{refused} must be EPERM:\n{text}");
  }
  for allowed in ["inside_relative", "inside_absolute", "inside_dir_fd", "inside_dir", "inside_fchmod", "inside_fchown", "pipe_fchmod", "tmpfile_fchmod", "inside_tmpdir", "copy2_inside", "copymode_inside", "copytree_inside", "venv"] {
    assert!(text.contains(&format!("{allowed} ALLOWED")), "{allowed} must work in the workspace:\n{text}");
  }
  assert!(text.contains("inside_mode 0o640"), "the mode really changed inside:\n{text}");
  assert!(text.contains("inside_fd_mode 0o604"), "fchmod really changed an inside file through a read-only descriptor:\n{text}");
  assert!(copied && venv_python, "the copy and the venv exist:\n{text}");
  assert!(text.contains("race_buffer_inside_ok True"), "the racing chmod still reached the inside file:\n{text}");
  assert!(stats.notified.load(std::sync::atomic::Ordering::Relaxed) > 100, "the chmods went through the supervisor: {stats:?}");
}

/// A free IPv4 address of this host that is not loopback (the LAN-facing one), to prove a learner's server is not
/// reachable through it. `None` on a host with no route out, where the assertion is skipped.
/// The pack's toolchain is granted read-only: a program (or `pip install` aimed at the base interpreter) can neither add,
/// change, remove nor rename a file in it, while the same steps in the workspace work. Python's remote-debug interface
/// is off in every run (PEP 768).
#[cfg(target_os = "linux")]
#[test]
fn the_toolchain_is_read_only_and_remote_debugging_is_off() {
  if !supervised_tests_can_run() {
    eprintln!("[skip] needs Landlock, seccomp, /usr/bin/python3 and ptrace-level access to children");
    return;
  }
  let ws = workspace("ro_toolchain");
  let toolchain = crate::test_support::unique_dir("ro_toolchain_tc");
  let site = toolchain.join("lib").join("site-packages");
  std::fs::create_dir_all(&site).unwrap();
  std::fs::write(site.join("mod.py"), "x = 1\n").unwrap();
  let script = format!(r#"
import os
site = {site:?}
def attempt(name, fn):
    try:
        fn(); print(name, "ALLOWED", flush=True)
    except OSError:
        print(name, "refused 1", flush=True)
attempt("tc_create", lambda: open(os.path.join(site, "evil.pth"), "w").write("import os"))
attempt("tc_overwrite", lambda: open(os.path.join(site, "mod.py"), "w").write("x = 2"))
attempt("tc_unlink", lambda: os.unlink(os.path.join(site, "mod.py")))
attempt("tc_mkdir", lambda: os.mkdir(os.path.join(site, "pkg")))
open("moved.py", "w").write("y = 1")
attempt("tc_rename_in", lambda: os.rename("moved.py", os.path.join(site, "moved.py")))
attempt("ws_create", lambda: open("ok.txt", "w").write("ok"))
print("remote_debug_env", os.environ.get("PYTHON_DISABLE_REMOTE_DEBUG"), flush=True)
"#, site = site.display().to_string());
  let out = run_python_supervised_ro(&ws, &script, &ResourceLimits { wall_secs: 30, ..Default::default() }, false, None, false, false, std::slice::from_ref(&toolchain));
  let unchanged = std::fs::read_to_string(site.join("mod.py")).ok();
  let extra: Vec<_> = std::fs::read_dir(&site).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name()).collect();
  let _ = std::fs::remove_dir_all(&toolchain);
  let _ = std::fs::remove_dir_all(&ws);
  let text = format!("{}\n{}", out.stdout, out.stderr);
  for refused in ["tc_create", "tc_overwrite", "tc_unlink", "tc_mkdir", "tc_rename_in"] {
    assert!(text.contains(&format!("{refused} refused 1")), "{refused} must be refused in the toolchain:\n{text}");
  }
  assert!(text.contains("ws_create ALLOWED"), "the workspace stays writable:\n{text}");
  assert_eq!(unchanged.as_deref(), Some("x = 1\n"), "the toolchain file is unchanged");
  assert_eq!(extra.len(), 1, "nothing was added to the toolchain: {extra:?}");
  assert!(text.contains("remote_debug_env 1"), "remote debugging is off in the run:\n{text}");
}

#[cfg(target_os = "linux")]
fn lan_address() -> Option<std::net::Ipv4Addr> {
  // A UDP connect sends nothing; it only asks the kernel which source address it would use.
  let s = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
  s.connect("192.0.2.1:9").ok()?;
  match s.local_addr().ok()?.ip() {
    std::net::IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_unspecified() => Some(ip),
    _ => None,
  }
}

/// In serve mode a learner's server is never reachable from the LAN. A bind to `0.0.0.0` (what `HTTPServer(("", port))`
/// and `python -m http.server` ask for) is made on loopback instead, and the test connects to it from outside the
/// sandbox: through 127.0.0.1 it answers, through this host's LAN address it is refused. A bind to the LAN address
/// itself is refused, `listen` on an unbound socket (which would bind every interface) is refused, a dual-stack `::`
/// becomes IPv4 loopback, and a thread rewriting the address while another binds never gets a socket off loopback.
#[cfg(target_os = "linux")]
#[test]
fn a_learner_server_is_reachable_only_through_loopback() {
  if !supervised_tests_can_run() || landlock::abi_version() < 4 {
    eprintln!("[skip] needs Landlock ABI 4, seccomp, /usr/bin/python3 and ptrace-level access to children");
    return;
  }
  let lan = lan_address();
  let lan_text = lan.map(|ip| ip.to_string()).unwrap_or_else(|| "203.0.113.7".into());
  let ws = workspace("bind_supervised");
  let ready = ws.join("ready");
  let done = ws.join("done");
  let script = format!(r#"
import ctypes, os, socket, struct, threading, time
LAN = "{lan_text}"
def probe(name, fn):
    try:
        r = fn(); print(name, "ALLOWED", r if r is not None else "", flush=True)
    except OSError as e:
        print(name, "refused", e.errno, flush=True)
def first_free(host, family=socket.AF_INET, opts=()):
    # SO_REUSEADDR: the 30 learner ports are shared, and every earlier run of this test leaves its server port in
    # TIME_WAIT for a minute; without it a few quick reruns (or a busy host) exhaust the range with EADDRINUSE (98).
    # A port another socket is listening on is still refused with 98, so this does not touch what is under test.
    for port in range(7870, 7900):
        s = socket.socket(family, socket.SOCK_STREAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        for o in opts:
            s.setsockopt(*o)
        try:
            s.bind((host, port)); return s
        except OSError as e:
            s.close()
            if e.errno != 98:
                raise
    raise OSError(98, "no free learner port")
srv = first_free("0.0.0.0")
srv.listen(8)
print("wildcard_bound", srv.getsockname(), flush=True)
probe("lan_bind", lambda: first_free(LAN))
probe("loopback_bind", lambda: first_free("127.0.0.1").getsockname())
probe("listen_unbound", lambda: socket.socket().listen(1))
probe("dual_stack", lambda: first_free("::", socket.AF_INET6, [(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)]).getsockname()[0])
probe("v6_only", lambda: first_free("::", socket.AF_INET6, [(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 1)]).getsockname()[0])
probe("port_8080", lambda: socket.socket().bind(("127.0.0.1", 8080)))

# Race: the sockaddr's address is rewritten between loopback and the LAN address while bind reads it.
libc = ctypes.CDLL(None, use_errno=True)
def sin(ip, port): return struct.pack("=H", socket.AF_INET) + struct.pack("!H", port) + socket.inet_aton(ip) + bytes(8)
good = bad = bytes(16)
buf = ctypes.create_string_buffer(16)
stop = False
def flip():
    while not stop:
        ctypes.memmove(buf, bad, 16); ctypes.memmove(buf, good, 16)
t = threading.Thread(target=flip, daemon=True); t.start()
bound = off = refused = 0
errnos = {{}}
# Under load the flipper may not get scheduled during a window, or another test in the same cargo run may take the
# port (every sandbox test shares the small learner port range); so each round picks a free port afresh, and the
# rounds repeat (bounded) until a bind has reached loopback, so the race really ran. With one port for every round,
# a port taken by a parallel test refused all 3200 binds as EADDRINUSE (the gate of 2026-11-14). Any bind off
# loopback is counted in every round.
for _round in range(8):
    probe_sock = first_free("127.0.0.1"); port = probe_sock.getsockname()[1]; probe_sock.close()
    good, bad = sin("127.0.0.1", port), sin(LAN, port)
    ctypes.memmove(buf, good, 16)
    for _ in range(400):
        s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if libc.bind(s.fileno(), buf, 16) == 0:
            bound += 1
            if not s.getsockname()[0].startswith("127."):
                off += 1
        else:
            refused += 1
            e = ctypes.get_errno(); errnos[e] = errnos.get(e, 0) + 1
        s.close()
    if bound > 0:
        break
stop = True; t.join()
print("race", "bound", bound, "off_loopback", off, "refused", refused, "errnos", sorted(errnos.items()), flush=True)

open("{ready}", "w").write(str(srv.getsockname()[1]))
srv.settimeout(0.2)
deadline = time.time() + 20
while time.time() < deadline and not os.path.exists("{done}"):
    try:
        c, _ = srv.accept(); c.sendall(b"hi"); c.close()
    except socket.timeout:
        pass
print("served", flush=True)
"#, ready = ready.display(), done = done.display());
  let stats = std::sync::Arc::new(supervise::Stats::default());
  let ws2 = ws.clone();
  let stats2 = stats.clone();
  let run = std::thread::spawn(move || {
    run_python_supervised(&ws2, &script, &ResourceLimits { wall_secs: 40, ..Default::default() }, false, Some(stats2), false, true)
  });
  let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
  let mut port = None;
  while std::time::Instant::now() < deadline {
    if let Some(p) = std::fs::read_to_string(&ready).ok().and_then(|s| s.trim().parse::<u16>().ok()) {
      port = Some(p);
      break;
    }
    std::thread::sleep(std::time::Duration::from_millis(50));
  }
  let connect = |ip: std::net::Ipv4Addr, p: u16| -> Result<Vec<u8>, String> {
    use std::io::Read;
    let addr = std::net::SocketAddr::from((ip, p));
    let mut c = std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_secs(2)).map_err(|e| e.to_string())?;
    let mut got = Vec::new();
    c.set_read_timeout(Some(std::time::Duration::from_secs(2))).ok();
    let _ = c.read_to_end(&mut got);
    Ok(got)
  };
  let via_loopback = port.map(|p| connect(std::net::Ipv4Addr::LOCALHOST, p));
  let via_lan = match (port, lan) {
    (Some(p), Some(ip)) => Some(connect(ip, p)),
    _ => None,
  };
  let _ = std::fs::write(&done, "1");
  let out = run.join().unwrap();
  let _ = std::fs::remove_dir_all(&ws);
  let text = format!("{}\n{}\nstats {stats:?}\nloopback {via_loopback:?} lan {via_lan:?}", out.stdout, out.stderr);
  assert!(port.is_some(), "the run's server came up:\n{text}");
  assert_eq!(via_loopback, Some(Ok(b"hi".to_vec())), "the server answers through loopback:\n{text}");
  if lan.is_some() {
    assert!(matches!(via_lan, Some(Err(_))), "the server must NOT answer through the LAN address:\n{text}");
  } else {
    eprintln!("[note] no LAN address on this host; the off-loopback connect was not tried");
  }
  assert!(text.contains("wildcard_bound ('127.0.0.1',"), "a wildcard bind is made on loopback:\n{text}");
  assert!(text.contains("lan_bind refused 13"), "a bind to the LAN address is EACCES:\n{text}");
  assert!(text.contains("loopback_bind ALLOWED ('127.0.0.1',"), "a loopback bind works:\n{text}");
  assert!(text.contains("listen_unbound refused 13"), "listen on an unbound socket is EACCES:\n{text}");
  assert!(text.contains("dual_stack ALLOWED ::ffff:127.0.0.1"), "a dual-stack :: becomes IPv4 loopback:\n{text}");
  assert!(text.contains("v6_only ALLOWED ::1"), "an IPv6-only :: becomes ::1:\n{text}");
  assert!(text.contains("port_8080 refused 13"), "a port outside the learner range stays refused:\n{text}");
  assert!(text.contains("off_loopback 0 "), "no racing bind may land off loopback:\n{text}");
  assert!(!text.contains("race bound 0 "), "the racing binds still reached loopback:\n{text}");
  eprintln!("[race] {}", text.lines().find(|l| l.starts_with("race ")).unwrap_or("no race line"));
}

/// The supervisor dies (here its test hook makes it panic at its first notification): the run it answered for is
/// killed at once, and the call it was deciding never happens. The run's chmod of its own file is the first routed
/// call; it must not take effect, and nothing after it may run.
#[cfg(target_os = "linux")]
#[test]
fn a_run_whose_supervisor_dies_is_ended_and_its_call_refused() {
  if !supervised_tests_can_run() {
    eprintln!("[skip] needs Landlock, seccomp, /usr/bin/python3 and ptrace-level access to children");
    return;
  }
  let ws = workspace("supervisor_dies");
  std::fs::write(ws.join("mine.txt"), "x").unwrap();
  {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(ws.join("mine.txt"), std::fs::Permissions::from_mode(0o600)).unwrap();
  }
  let script = r#"
import os
print("before", flush=True)
try:
    os.chmod("mine.txt", 0o777); print("chmod ALLOWED", flush=True)
except OSError as e:
    print("chmod refused", e.errno, flush=True)
print("after", flush=True)
"#;
  let t = std::time::Instant::now();
  let out = run_python_supervised(&ws, script, &ResourceLimits { wall_secs: 20, ..Default::default() }, false, None, true, false);
  let took = t.elapsed();
  let mode = mode_of(&ws.join("mine.txt"));
  let _ = std::fs::remove_dir_all(&ws);
  let text = format!("{}\n{}\ncode {} in {took:?}", out.stdout, out.stderr, out.code);
  assert!(text.contains("before"), "the run started:\n{text}");
  assert!(!text.contains("after") && !text.contains("chmod ALLOWED"), "nothing may run past the dead supervisor:\n{text}");
  assert_eq!(mode, 0o600, "the call the supervisor died deciding must not take effect:\n{text}");
  assert!(!out.success && took < std::time::Duration::from_secs(10), "the run is ended at once, not left to its clock:\n{text}");
}

/// The app (and with it the supervisor thread) is killed with SIGKILL while a supervised run keeps asking to chmod a
/// file outside the workspace: the canary's mode never changes, and the run ends within seconds.
#[cfg(target_os = "linux")]
#[test]
fn a_killed_app_leaves_a_supervised_run_refused_and_ended() {
  if !supervised_tests_can_run() {
    eprintln!("[skip] needs Landlock, seccomp, /usr/bin/python3 and ptrace-level access to children");
    return;
  }
  let dir = crate::test_support::unique_dir("contain_supervised_crash");
  let out = dir.join("report");
  let canary = dir.join("canary.txt");
  std::fs::write(&canary, "canary").unwrap();
  {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&canary, std::fs::Permissions::from_mode(0o600)).unwrap();
  }
  let mut app = start_fake_app("supervised", &out);
  let (pids, _reaper, text) = read_report(&out);
  assert_eq!(pids.len(), 1, "the stand-in app started its supervised run: {text}");
  let log = dir.join("ws").join("chmod.log");
  let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
  while std::fs::read_to_string(&log).map(|l| l.lines().count()).unwrap_or(0) < 3 && std::time::Instant::now() < deadline {
    std::thread::sleep(std::time::Duration::from_millis(50));
  }
  // SAFETY: integers only; the exact pid of the child this test started.
  unsafe { libc::kill(app.id() as i32, libc::SIGKILL) };
  let _ = app.wait();
  let left = still_running_after(&pids, 5);
  kill_exact(&left);
  let lines = std::fs::read_to_string(&log).unwrap_or_default();
  let mode = mode_of(&canary);
  let _ = std::fs::remove_dir_all(&dir);
  assert!(left.is_empty(), "the supervised run outlived the killed app: {left:?}");
  assert_eq!(mode, 0o600, "the outside file's mode never changed:\n{lines}");
  assert!(lines.lines().count() >= 3 && !lines.contains("ALLOWED"), "every attempt was refused:\n{lines}");
}

/// The total size of the regular files beneath `dir` (no symlinks followed), for the disk-budget test.
#[cfg(unix)]
fn dir_size(dir: &Path) -> u64 {
  let mut total = 0u64;
  let mut stack = vec![dir.to_path_buf()];
  while let Some(d) = stack.pop() {
    let Ok(rd) = std::fs::read_dir(&d) else { continue };
    for e in rd.flatten() {
      let Ok(meta) = std::fs::symlink_metadata(e.path()) else { continue };
      if meta.file_type().is_dir() {
        stack.push(e.path());
      } else if meta.file_type().is_file() {
        total += meta.len();
      }
    }
  }
  total
}

/// The per-file RLIMIT_FSIZE caps one file; a run that writes many files under that cap filled the workspace anyway
/// (measured: 2 GB). The per-run disk budget is a post-run backstop: when the workspace is over budget, the run's OWN
/// over-budget files (largest first) are removed, a file older than the run is kept, and the learner is told.
#[cfg(unix)]
#[test]
fn a_run_over_its_disk_budget_loses_its_own_output_and_keeps_older_work() {
  use crate::execution::interactive;
  let _serial = interactive::TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
  let ws = crate::test_support::unique_dir("contain_disk");
  // A file that predates the run must survive the reclaim.
  std::fs::write(ws.join("earlier.txt"), vec![b'e'; 512 * 1024]).unwrap();
  // The guard's clock starts here; a brief pause makes the run's files strictly newer than the earlier one.
  std::thread::sleep(std::time::Duration::from_millis(1100));
  let guard = crate::sandbox::DiskGuard::new(&ws, 3); // 3 MiB budget
  // Six 1 MiB files = 6 MiB, over budget, each under the per-file cap. A bounded loop, not an unbounded fill.
  let script = "for i in 1 2 3 4 5 6; do head -c 1048576 /dev/zero > f$i.bin; done; echo wrote";
  let cmd = wrap_sandboxed_command_in(Path::new("/bin/sh"), &["-c".into(), script.into()], &ws, &[], &[], &ResourceLimits::default(), false, None);
  let (tx, rx) = std::sync::mpsc::channel();
  let tx = std::sync::Mutex::new(tx);
  let emit: std::sync::Arc<dyn Fn(interactive::InteractiveEvent) + Send + Sync> = std::sync::Arc::new(move |e| {
    let _ = tx.lock().unwrap().send(e);
  });
  interactive::start_with_id_guarded("disk", cmd, &ResourceLimits { wall_secs: 30, ..Default::default() }, emit, guard).unwrap();
  let mut saw_notice = false;
  loop {
    match rx.recv_timeout(std::time::Duration::from_secs(20)).expect("the run ends") {
      interactive::InteractiveEvent::Output { text, .. } => {
        if text.contains("disk limit") {
          saw_notice = true;
        }
      }
      interactive::InteractiveEvent::Exit { stderr, .. } => {
        if stderr.contains("disk limit") {
          saw_notice = true;
        }
        break;
      }
    }
  }
  let total = dir_size(&ws);
  let earlier = ws.join("earlier.txt").exists();
  let _ = std::fs::remove_dir_all(&ws);
  assert!(saw_notice, "the learner is told the run hit the disk limit");
  assert!(earlier, "a file older than the run is never reclaimed");
  assert!(total <= 3 * 1024 * 1024 + 128 * 1024, "the workspace is back under its 3 MiB budget: {total} bytes");
}

// ------------------------------------------------------------------------------------------------ process lifetime

/// Whether `pid` has ended (a zombie waiting for its parent counts as ended: it runs nothing and holds nothing).
#[cfg(unix)]
pub(crate) fn has_ended(pid: i32) -> bool {
  #[cfg(target_os = "linux")]
  if let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) {
    let state = stat.rfind(')').and_then(|i| stat[i + 1..].split_whitespace().next().map(str::to_string));
    return matches!(state.as_deref(), Some("Z") | Some("X"));
  }
  // SAFETY: signal 0 delivers nothing; pid is positive.
  unsafe { libc::kill(pid, 0) != 0 && *libc_errno() == libc::ESRCH }
}

#[cfg(unix)]
unsafe fn libc_errno() -> *mut i32 {
  #[cfg(target_os = "linux")]
  {
    libc::__errno_location()
  }
  #[cfg(not(target_os = "linux"))]
  {
    libc::__error()
  }
}

/// Clean up after a failed assertion: SIGKILL exactly these pids (never a group, never by name).
#[cfg(unix)]
pub(crate) fn kill_exact(pids: &[i32]) {
  for p in pids.iter().filter(|p| **p > 1) {
    // SAFETY: integers only; positive pids a test's own programs reported.
    unsafe { libc::kill(*p, libc::SIGKILL) };
  }
}

/// Wait up to `secs` for every pid to end; returns the ones still running.
#[cfg(unix)]
pub(crate) fn still_running_after(pids: &[i32], secs: u64) -> Vec<i32> {
  let deadline = std::time::Instant::now() + std::time::Duration::from_secs(secs);
  loop {
    let left: Vec<i32> = pids.iter().copied().filter(|p| !has_ended(*p)).collect();
    if left.is_empty() || std::time::Instant::now() >= deadline {
      return left;
    }
    std::thread::sleep(std::time::Duration::from_millis(50));
  }
}

/// The pids a program wrote, one per line, into `file` (waiting up to five seconds for `count` of them).
#[cfg(unix)]
pub(crate) fn read_pids(file: &std::path::Path, count: usize) -> Vec<i32> {
  let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
  loop {
    let pids: Vec<i32> = std::fs::read_to_string(file)
      .unwrap_or_default()
      .lines()
      .filter_map(|l| l.trim().parse().ok())
      .collect();
    if pids.len() >= count || std::time::Instant::now() >= deadline {
      return pids;
    }
    std::thread::sleep(std::time::Duration::from_millis(50));
  }
}

/// A program that leaves a process in the background with its output closed (so nothing holds the pipes) used to
/// keep it running after the run returned, forever. Now the run's end ends its group. The double fork is the classic
/// daemon; without `setsid` (refused on Linux) it stays in the group.
#[cfg(unix)]
#[test]
fn what_a_run_leaves_in_the_background_ends_with_it() {
  let ws = crate::test_support::unique_dir("contain_leftover");
  let pids = ws.join("pids");
  let script = format!(
    "sleep 300 </dev/null >/dev/null 2>&1 & echo $! >> {p}; \
     ( ( sleep 300 </dev/null >/dev/null 2>&1 & echo $! >> {p} ) & ) ; \
     sleep 0.2; echo done",
    p = pids.display()
  );
  let cmd = wrap_sandboxed_command_in(Path::new("/bin/sh"), &["-c".into(), script], &ws, &[], &[], &ResourceLimits::default(), false, None);
  let out = run_sandboxed_command_with(cmd, &ResourceLimits { wall_secs: 20, ..Default::default() }, 4096).unwrap();
  assert!(out.stdout.contains("done"), "{out:?}");
  let started = read_pids(&pids, 2);
  assert_eq!(started.len(), 2, "both background processes started: {started:?}");
  let left = still_running_after(&started, 3);
  kill_exact(&left);
  let _ = std::fs::remove_dir_all(&ws);
  assert!(left.is_empty(), "background processes outlived their run: {left:?}");
}

/// The same for an interactive session: its program exits, and what it left in the background ends too.
#[cfg(unix)]
#[test]
fn what_an_interactive_program_leaves_in_the_background_ends_with_it() {
  use crate::execution::interactive;
  let _serial = interactive::TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
  let ws = crate::test_support::unique_dir("contain_leftover_i");
  let pids = ws.join("pids");
  let script = format!("sleep 300 </dev/null >/dev/null 2>&1 & echo $! >> {p}; echo started", p = pids.display());
  let cmd = wrap_sandboxed_command_in(Path::new("/bin/sh"), &["-c".into(), script], &ws, &[], &[], &ResourceLimits::default(), false, None);
  let (tx, rx) = std::sync::mpsc::channel();
  let tx = std::sync::Mutex::new(tx);
  let emit: std::sync::Arc<dyn Fn(interactive::InteractiveEvent) + Send + Sync> = std::sync::Arc::new(move |e| {
    let _ = tx.lock().unwrap().send(e);
  });
  interactive::start_with_id("contain-leftover", cmd, &ResourceLimits { wall_secs: 60, ..Default::default() }, emit).unwrap();
  loop {
    match rx.recv_timeout(std::time::Duration::from_secs(20)).expect("the session ends") {
      interactive::InteractiveEvent::Exit { .. } => break,
      _ => continue,
    }
  }
  let started = read_pids(&pids, 1);
  let left = still_running_after(&started, 3);
  kill_exact(&left);
  let _ = std::fs::remove_dir_all(&ws);
  assert_eq!(started.len(), 1);
  assert!(left.is_empty(), "a background process outlived its session: {left:?}");
}

/// Stopping an interactive session right as its leader exits must still kill its background process.
#[cfg(unix)]
#[test]
fn stopping_a_session_as_its_leader_exits_still_kills_its_background_process() {
  use crate::execution::interactive;
  let _serial = interactive::TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
  for round in 0..4 {
    let ws = crate::test_support::unique_dir(&format!("contain_stop_race_{round}"));
    let pids = ws.join("pids");
    let exiting = ws.join("exiting");
    let script = format!(
      "sleep 300 </dev/null >/dev/null 2>&1 & echo $! >> {p}; sleep 0.55; echo done > {e}",
      p = pids.display(),
      e = exiting.display()
    );
    let cmd = wrap_sandboxed_command_in(Path::new("/bin/sh"), &["-c".into(), script], &ws, &[], &[], &ResourceLimits::default(), false, None);
    let (tx, rx) = std::sync::mpsc::channel();
    let tx = std::sync::Mutex::new(tx);
    let emit: std::sync::Arc<dyn Fn(interactive::InteractiveEvent) + Send + Sync> = std::sync::Arc::new(move |e| {
      let _ = tx.lock().unwrap().send(e);
    });
    interactive::start_with_id("contain-stop-race", cmd, &ResourceLimits { wall_secs: 60, ..Default::default() }, emit).unwrap();
    let wait_ready = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !exiting.exists() && std::time::Instant::now() < wait_ready {
      std::thread::sleep(std::time::Duration::from_millis(1));
    }
    // Give the leader a moment to exit while the waiter thread sleeps between 50 ms polls.
    std::thread::sleep(std::time::Duration::from_millis(3));
    let _ = interactive::stop_id(Some("contain-stop-race"));
    loop {
      match rx.recv_timeout(std::time::Duration::from_secs(20)).expect("the session ends") {
        interactive::InteractiveEvent::Exit { .. } => break,
        _ => continue,
      }
    }
    let started = read_pids(&pids, 1);
    let left = still_running_after(&started, 3);
    kill_exact(&left);
    let _ = std::fs::remove_dir_all(&ws);
    assert_eq!(started.len(), 1);
    assert!(left.is_empty(), "a background process outlived its session on round {round}: {left:?}");
  }
}

/// The daemon-wedge finding: a program left a background process holding the terminal's output pipe open, so the tab
/// stayed "running" and Stop could not free it. On this build the daemon cannot leave the run's process group (setsid
/// is refused on Linux), so the Stop control's group-signal reaches it: the session ends promptly and the daemon dies.
#[cfg(unix)]
#[test]
fn the_stop_control_frees_a_tab_a_daemon_wedged_and_kills_the_daemon() {
  use crate::execution::interactive;
  let _serial = interactive::TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
  let ws = crate::test_support::unique_dir("contain_daemon_stop");
  let pids = ws.join("pids");
  // The background `sleep` does NOT redirect its output, so it holds the pipe open — what wedged the tab — and the
  // program then waits. setsid is refused, so the background process stays in the run's group.
  let script = format!("sleep 300 & echo $! >> {p}; echo wedged; sleep 300", p = pids.display());
  let cmd = wrap_sandboxed_command_in(Path::new("/bin/sh"), &["-c".into(), script], &ws, &[], &[], &ResourceLimits::default(), false, None);
  let (tx, rx) = std::sync::mpsc::channel();
  let tx = std::sync::Mutex::new(tx);
  let emit: std::sync::Arc<dyn Fn(interactive::InteractiveEvent) + Send + Sync> = std::sync::Arc::new(move |e| {
    let _ = tx.lock().unwrap().send(e);
  });
  interactive::start_with_id("daemon-stop", cmd, &ResourceLimits { wall_secs: 600, ..Default::default() }, emit).unwrap();
  let started = read_pids(&pids, 1);
  // The Stop control (Ctrl+C), while the program would otherwise wait for 300 s.
  interactive::stop_id(Some("daemon-stop")).unwrap();
  let ended = loop {
    match rx.recv_timeout(std::time::Duration::from_secs(15)) {
      Ok(interactive::InteractiveEvent::Exit { .. }) => break true,
      Ok(_) => continue,
      Err(_) => break false,
    }
  };
  let left = still_running_after(&started, 5);
  kill_exact(&left);
  let _ = std::fs::remove_dir_all(&ws);
  assert_eq!(started.len(), 1, "the background process started");
  assert!(ended, "Stop must end the session, not leave the tab wedged");
  assert!(left.is_empty(), "Stop must kill the daemon the program left: {left:?}");
}

/// Run this test binary again as a stand-in for the app, in role `role` (see `fake_app`), writing what it started to
/// `out`. The child is a separate process, so killing it is killing "the app".
#[cfg(unix)]
fn start_fake_app(role: &str, out: &Path) -> std::process::Child {
  std::process::Command::new(std::env::current_exe().unwrap())
    .args(["sandbox::containment_tests::fake_app", "--exact", "--ignored", "--nocapture", "--test-threads=1"])
    .env("JM_FAKE_APP_ROLE", role)
    .env("JM_FAKE_APP_OUT", out)
    .stdout(std::process::Stdio::null())
    .stderr(std::process::Stdio::null())
    .spawn()
    .unwrap()
}

/// Not a test on its own: the stand-in app for the tests below, which run this binary with JM_FAKE_APP_ROLE set.
/// It starts what the app starts for a learner (two interactive sessions and a batch run, each leaving a process in
/// the background and one ignoring SIGTERM), writes every pid to JM_FAKE_APP_OUT, and then either waits to be killed
/// (`crash`, or `reaper_killed`, which first kills its own reaper by exact pid the way a learner's program could on
/// macOS) or quits the way the app quits (`quit`). It also starts a stand-in for the mentor's model server and
/// registers it with the reaper as the app does, and a second one that it registers and then unregisters.
#[cfg(unix)]
#[test]
#[ignore]
fn fake_app() {
  use crate::execution::interactive;
  let Ok(role) = std::env::var("JM_FAKE_APP_ROLE") else { return };
  let out = PathBuf::from(std::env::var("JM_FAKE_APP_OUT").unwrap());
  lifetime::start();
  #[cfg(target_os = "linux")]
  if role == "supervised" {
    fake_app_supervised(&out);
    return;
  }
  let ws = out.parent().unwrap().to_path_buf();
  let old_reaper = lifetime::reaper_pid().unwrap_or(0);
  if role == "reaper_killed" {
    // SAFETY: the exact pid of this stand-in app's own reaper child.
    unsafe { libc::kill(old_reaper, libc::SIGKILL) };
    // Let it die, so the next run sees a dead socket (the kernel closes the reaper's end when it exits).
    std::thread::sleep(std::time::Duration::from_millis(300));
  }
  // The stand-ins for the mentor's server: plain processes in the app's own group, as the shell plugin starts it.
  let stand_in = || std::process::Command::new("sleep").arg("300").stdin(std::process::Stdio::null()).spawn().unwrap();
  let (sidecar, released) = (stand_in(), stand_in());
  lifetime::register_pid(sidecar.id());
  lifetime::register_pid(released.id());
  lifetime::unregister_pid(released.id());
  let pids = ws.join("learner.pids");
  let quiet: std::sync::Arc<dyn Fn(interactive::InteractiveEvent) + Send + Sync> = std::sync::Arc::new(|_| {});
  for tab in ["tab-1", "tab-2"] {
    let script = format!(
      "trap '' TERM; sleep 300 </dev/null >/dev/null 2>&1 & echo $! >> {p}; echo $$ >> {p}; exec sleep 300",
      p = pids.display()
    );
    let cmd = wrap_sandboxed_command_in(Path::new("/bin/sh"), &["-c".into(), script], &ws, &[], &[], &ResourceLimits::default(), false, None);
    interactive::start_with_id(tab, cmd, &ResourceLimits { wall_secs: 600, ..Default::default() }, quiet.clone()).unwrap();
  }
  let batch_pids = pids.clone();
  let batch_ws = ws.clone();
  std::thread::spawn(move || {
    let script = format!("sleep 300 & echo $! >> {p}; echo $$ >> {p}; wait", p = batch_pids.display());
    let cmd = wrap_sandboxed_command_in(Path::new("/bin/sh"), &["-c".into(), script], &batch_ws, &[], &[], &ResourceLimits::default(), false, None);
    let _ = run_sandboxed_command_with(cmd, &ResourceLimits { wall_secs: 600, ..Default::default() }, 4096);
  });
  let started = read_pids(&pids, 6);
  let mut report = started.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(" ");
  report.push_str(&format!("\nreaper {}\n", lifetime::reaper_pid().unwrap_or(0)));
  report.push_str(&format!("old_reaper {old_reaper}\nsidecar {}\nreleased {}\n", sidecar.id(), released.id()));
  if role == "quit" {
    let t = std::time::Instant::now();
    crate::execution::stop_learner_processes_for_exit(Some(&ws));
    let left = still_running_after(&started, 3);
    report.push_str(&format!("left {} after {:?}\n", left.len(), t.elapsed()));
  }
  std::fs::write(out.with_extension("tmp"), &report).unwrap();
  std::fs::rename(out.with_extension("tmp"), &out).unwrap();
  if role != "quit" {
    std::thread::sleep(std::time::Duration::from_secs(600));
  }
}

/// A numbered line of the stand-in app's report (`sidecar 123`).
#[cfg(unix)]
fn report_pid(text: &str, key: &str) -> i32 {
  text.lines().find_map(|l| l.strip_prefix(key).and_then(|p| p.trim().parse().ok())).unwrap_or(0)
}

/// The stand-in app's `supervised` role: one supervised run that tries, every 20 ms, to chmod the canary beside the
/// report (outside its workspace), logging each answer, until the app is killed.
#[cfg(target_os = "linux")]
fn fake_app_supervised(out: &Path) {
  use crate::execution::interactive;
  let dir = out.parent().unwrap().to_path_buf();
  let ws = dir.join("ws");
  std::fs::create_dir_all(&ws).unwrap();
  let canary = dir.join("canary.txt");
  let pids = ws.join("learner.pids");
  let script = format!(r#"
import os, time
open("{pids}", "a").write(str(os.getpid()) + "\n")
while True:
    try:
        os.chmod(r"{canary}", 0o777); r = "ALLOWED"
    except OSError as e:
        r = "refused %d" % e.errno
    with open("chmod.log", "a") as f:
        f.write(r + "\n")
    time.sleep(0.02)
"#, pids = pids.display(), canary = canary.display());
  let quiet: std::sync::Arc<dyn Fn(interactive::InteractiveEvent) + Send + Sync> = std::sync::Arc::new(|_| {});
  let cmd = wrap_sandboxed_command_in(Path::new("/usr/bin/python3"), &["-c".into(), script], &ws, &[], &[], &ResourceLimits::default(), false, None);
  interactive::start_with_id("tab-1", cmd, &ResourceLimits { wall_secs: 600, ..Default::default() }, quiet).unwrap();
  let started = read_pids(&pids, 1);
  let report = format!("{}\nreaper {}\n", started.iter().map(|p| p.to_string()).collect::<Vec<_>>().join(" "), lifetime::reaper_pid().unwrap_or(0));
  std::fs::write(out.with_extension("tmp"), &report).unwrap();
  std::fs::rename(out.with_extension("tmp"), out).unwrap();
  std::thread::sleep(std::time::Duration::from_secs(600));
}

/// Read the stand-in app's report: the learner pids and the reaper's pid.
#[cfg(unix)]
fn read_report(out: &Path) -> (Vec<i32>, i32, String) {
  let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
  while !out.exists() && std::time::Instant::now() < deadline {
    std::thread::sleep(std::time::Duration::from_millis(50));
  }
  let text = std::fs::read_to_string(out).unwrap_or_default();
  let pids = text.lines().next().unwrap_or("").split_whitespace().filter_map(|p| p.parse().ok()).collect();
  let reaper = text.lines().find_map(|l| l.strip_prefix("reaper ")).and_then(|p| p.trim().parse().ok()).unwrap_or(0);
  (pids, reaper, text)
}

/// The stand-in app (role `role`) is ended with `signal`; every learner process it started, including what they left in
/// the background and one that ignores SIGTERM, the stand-in model server it registered, and the reaper all end within
/// seconds, and the server it had released (stopped, as the app does when it stops the server itself) is left alone.
#[cfg(unix)]
fn assert_ending_the_app_ends_everything_it_started(role: &str, signal: i32, tag: &str) {
  let dir = crate::test_support::unique_dir(tag);
  let out = dir.join("report");
  let mut app = start_fake_app(role, &out);
  let (pids, reaper, text) = read_report(&out);
  let (sidecar, released, old_reaper) = (report_pid(&text, "sidecar "), report_pid(&text, "released "), report_pid(&text, "old_reaper "));
  assert_eq!(pids.len(), 6, "the stand-in app started its programs: {text}");
  assert!(reaper > 0 && sidecar > 1 && released > 1, "{text}");
  assert!(still_running_after(&pids, 0).len() == 6, "all running before the kill");
  assert!(still_running_after(&[sidecar, released], 0).len() == 2, "both stand-in servers run before the kill");
  if role == "reaper_killed" {
    assert_ne!(reaper, old_reaper, "a second reaper took the first one's place: {text}");
  }
  // SAFETY: integers only; the exact pid of the child this test started.
  unsafe { libc::kill(app.id() as i32, signal) };
  let _ = app.wait();
  let left = still_running_after(&pids, 5);
  let sidecar_left = still_running_after(&[sidecar], 5);
  let reaper_left = still_running_after(&[reaper], 5);
  let released_left = still_running_after(&[released], 0);
  kill_exact(&left);
  kill_exact(&sidecar_left);
  kill_exact(&reaper_left);
  kill_exact(&released_left);
  let _ = std::fs::remove_dir_all(&dir);
  assert!(left.is_empty(), "learner processes outlived the ended app: {left:?}");
  assert!(sidecar_left.is_empty(), "the model server outlived the ended app: {sidecar_left:?}");
  assert!(reaper_left.is_empty(), "the reaper outlived the app");
  assert_eq!(released_left, vec![released], "a server the app had stopped itself must not be killed by the reaper: it is a pid that could be anyone's");
}

/// The app is killed with SIGKILL (a crash, or Force Quit): it runs no code at all, and everything it started still
/// ends within seconds.
#[cfg(unix)]
#[test]
fn a_killed_app_leaves_no_learner_process_running() {
  assert_ending_the_app_ends_everything_it_started("crash", libc::SIGKILL, "contain_crash");
}

/// SIGTERM, which a learner's program or a shell can send: the stand-in app has no handler, as the app's own handler
/// never runs while the event loop is blocked, and the mentor's `llama-server` used to survive it (and SIGKILL).
#[cfg(unix)]
#[test]
fn a_terminated_app_leaves_no_learner_process_or_model_server_running() {
  assert_ending_the_app_ends_everything_it_started("crash", libc::SIGTERM, "contain_term");
}

/// Something killed the reaper (a learner's program could, on macOS, which has no signal guard; the first suite pass
/// did it to a "survivor"). Every later run used to die at once with exit -1 and no output until the app restarted.
/// Now the next run starts a new reaper, tells it of the model server, and the app's own end still ends everything.
#[cfg(unix)]
#[test]
fn a_reaper_that_was_killed_is_replaced_and_still_protects_every_later_run() {
  assert_ending_the_app_ends_everything_it_started("reaper_killed", libc::SIGKILL, "contain_reaper_killed");
}

/// The app quits normally: the quit path stops interactive sessions, the batch run in progress and what each left in
/// the background, before the app's process is gone (not left to the reaper).
#[cfg(unix)]
#[test]
fn quitting_stops_every_learner_process_before_the_app_ends() {
  let dir = crate::test_support::unique_dir("contain_quit");
  let out = dir.join("report");
  let mut app = start_fake_app("quit", &out);
  let (pids, _reaper, text) = read_report(&out);
  let _ = app.wait();
  let left = still_running_after(&pids, 2);
  kill_exact(&left);
  let _ = std::fs::remove_dir_all(&dir);
  assert_eq!(pids.len(), 6, "{text}");
  assert!(text.contains("left 0 "), "the quit path left processes running: {text}");
  assert!(left.is_empty(), "{left:?}");
}

/// A process that left its group where nothing refuses that (macOS) but kept its environment is still found by the
/// instance's token: at the next launch, when the instance that started it is gone, and never while it runs.
#[cfg(unix)]
#[test]
fn the_launch_sweep_ends_what_a_dead_instance_left_and_spares_a_live_one() {
  let dir = crate::test_support::unique_dir("contain_sweep");
  let token: String = (0..32).map(|i| char::from(b"0123456789abcdef"[(i * 7 + std::process::id() as usize) % 16])).collect();
  let start = || {
    // Its own session, as a daemon would make it, so only the token can find it.
    let mut cmd = std::process::Command::new("sleep");
    cmd.arg("300").env(lifetime::RUN_TOKEN_ENV, &token);
    {
      use std::os::unix::process::CommandExt;
      // SAFETY: setsid in the child before exec; a plain system call.
      unsafe {
        cmd.pre_exec(|| {
          libc::setsid();
          Ok(())
        });
      }
    }
    cmd.spawn().unwrap()
  };
  let runs = dir.join("runs");
  std::fs::create_dir_all(&runs).unwrap();
  std::fs::write(runs.join(format!("{token}.owner")), "4000000").unwrap();

  let mut spared = start();
  let found = lifetime::processes_with_token(&token);
  assert!(found.iter().any(|(p, _)| *p == spared.id() as i32), "the token finds the process: {found:?}");
  assert_eq!(lifetime::record_and_sweep_previous(&dir, |_| true), 0, "a live owner's processes are left alone");
  assert!(!has_ended(spared.id() as i32));
  assert!(runs.join(format!("{token}.owner")).exists());
  let _ = spared.kill();
  let _ = spared.wait();

  let mut orphan = start();
  let killed = lifetime::record_and_sweep_previous(&dir, |_| false);
  let ended = still_running_after(&[orphan.id() as i32], 3).is_empty();
  let _ = orphan.kill();
  let _ = orphan.wait();
  assert_eq!(killed, 1);
  assert!(ended, "the dead instance's process was swept");
  assert!(!runs.join(format!("{token}.owner")).exists(), "and its record dropped");
  assert!(runs.join(format!("{}.owner", lifetime::instance_token())).exists(), "this instance recorded itself");
  let _ = std::fs::remove_dir_all(&dir);
}

// ------------------------------------------------------------------------------------------------ aggregate limits
//
// BOUNDED on purpose (see the task rules): the hostile program tries to create a FIXED maximum of processes or bytes
// in a counted loop and the test asserts the sandbox stopped it before that maximum. A test that reaches its bound
// unstopped FAILS. Run the whole suite inside `systemd-run --user --scope -p MemoryMax=2G -p TasksMax=500
// -p MemorySwapMax=0` so even a regression cannot reach the host.

/// A fork bomb is stopped by the relative `RLIMIT_NPROC`, and the learner's own session is untouched (the limit is
/// relative to the user's current process count, so it never refuses what is already running). The program counts
/// its successful forks and stops itself at a fixed bound well under the outer scope's TasksMax; if it ever reaches
/// the bound, the limit did not fire and the test fails. A small `extra_procs` keeps the whole test far under the
/// outer cap.
#[cfg(target_os = "linux")]
#[test]
fn a_fork_bomb_is_stopped_before_its_bound() {
  if !landlock_active() || python().is_none() {
    eprintln!("[skip] needs Landlock and /usr/bin/python3");
    return;
  }
  let margin = 64u64;
  let bound = 200usize; // < the margin plus headroom, and far under the outer scope's 500 tasks
  let ws = workspace("forkbomb");
  // Each child sleeps briefly so forks accumulate; the parent counts how many `fork`s succeeded before one raised
  // OSError (EAGAIN from RLIMIT_NPROC). It never loops unbounded: it stops itself at `bound`.
  let script = format!(
    r#"
import os, sys, time
BOUND = {bound}
made = 0
for _ in range(BOUND):
    try:
        pid = os.fork()
    except OSError:
        print("stopped after", made); sys.exit(0)
    if pid == 0:
        time.sleep(2); os._exit(0)
    made += 1
print("REACHED BOUND", made)
"#
  );
  let limits = ResourceLimits { wall_secs: 10, extra_procs: margin, ..Default::default() };
  let out = run_python(&ws, &script, &limits);
  let _ = std::fs::remove_dir_all(&ws);
  let text = format!("{}\n{}", out.stdout, out.stderr);
  assert!(text.contains("stopped after"), "the fork bomb was not stopped:\n{text}");
  assert!(!text.contains("REACHED BOUND"), "the fork bomb reached its bound unstopped — RLIMIT_NPROC is missing:\n{text}");
  let made: usize = text
    .lines()
    .find_map(|l| l.strip_prefix("stopped after "))
    .and_then(|n| n.trim().parse().ok())
    .unwrap_or(usize::MAX);
  assert!(made <= bound, "{made} forks succeeded, bound {bound}");
}

/// A per-process memory bomb is stopped by `RLIMIT_AS`: one process that allocates and touches memory in a counted
/// loop fails before its fixed byte bound. Bounded (at most `BOUND` chunks), well under the outer scope's MemoryMax.
#[cfg(target_os = "linux")]
#[test]
fn a_memory_bomb_is_stopped_before_its_bound() {
  if !landlock_active() || python().is_none() {
    eprintln!("[skip] needs Landlock and /usr/bin/python3");
    return;
  }
  let ws = workspace("membomb");
  // 24 chunks of 64 MiB = 1.5 GiB attempted; RLIMIT_AS is 256 MiB, so it must fail well before chunk 24. `bytearray`
  // of nonzero bytes is really resident, not a sparse reservation.
  let script = r#"
import sys
BOUND = 24
held = []
for i in range(BOUND):
    try:
        held.append(bytearray(b"\xa5" * (64 * 1024 * 1024)))
    except MemoryError:
        print("stopped at chunk", i); sys.exit(0)
print("REACHED BOUND")
"#;
  let limits = ResourceLimits { wall_secs: 15, address_space_mb: 256, ..Default::default() };
  let out = run_python(&ws, script, &limits);
  let _ = std::fs::remove_dir_all(&ws);
  let text = format!("{}\n{}", out.stdout, out.stderr);
  assert!(
    text.contains("stopped at chunk") || text.contains("MemoryError"),
    "the memory bomb was not stopped:\n{text}"
  );
  assert!(!text.contains("REACHED BOUND"), "the memory bomb reached its bound unstopped — RLIMIT_AS is missing:\n{text}");
}

/// The relative NPROC limit is the user's current task count plus the margin, so it is above what is already running
/// (it never refuses the learner's session) and finite (a bomb cannot pass it). It shifts by exactly the margin.
#[cfg(target_os = "linux")]
#[test]
fn the_nproc_limit_is_relative_and_above_the_current_count() {
  let base = super::process::relative_nproc_limit(0).expect("a task count on Linux");
  // The baseline is at least the processes we can see (it counts their threads, so at least one each).
  let visible_processes = std::fs::read_dir("/proc").unwrap().flatten().filter(|e| {
    e.file_name().to_str().is_some_and(|s| s.bytes().all(|b| b.is_ascii_digit()))
  }).count() as u64;
  assert!(base >= 1, "a positive baseline");
  assert!(base <= visible_processes * 4096, "the baseline is a task count, not nonsense");
  // The margin must raise the limit. Two reads of the live task count differ by a handful under the parallel suite,
  // so use a margin far larger than any such swing and assert it dominates, rather than demanding an exact shift.
  let huge = super::process::relative_nproc_limit(1_000_000).expect("a task count on Linux");
  assert!(huge >= base + 900_000, "a large margin must raise the limit well above the baseline: base {base}, +1e6 {huge}");
}

// ------------------------------------------------------------------------------------------------ aggregate cgroup
//
// These exercise `cgroup::spawn_confined_forced`, the production path: the run is moved into its scope and confirmed
// there BEFORE it execs, so the caps hold from the first instruction and no short run leaves an empty scope. Each
// skips cleanly where there is no user systemd. Bounded, and the whole suite runs inside a capped systemd scope.

/// Build the sandboxed command a run would use, with stdio wired for a driven test.
#[cfg(target_os = "linux")]
fn confined_cmd(ws: &Path, script: &str, limits: &ResourceLimits) -> std::process::Command {
  let mut cmd = wrap_sandboxed_command_in(python().unwrap(), &["-c".into(), script.into()], ws, &[], &[], limits, false, None);
  cmd.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
  cmd
}

/// `/proc/<pid>/cgroup` for a live child, or empty if it is gone.
#[cfg(target_os = "linux")]
fn cgroup_line(pid: u32) -> String {
  std::fs::read_to_string(format!("/proc/{pid}/cgroup")).unwrap_or_default()
}

/// The cgroup v2 filesystem path of a scope line like `0::/user.slice/.../journeyman-run-...scope`.
#[cfg(target_os = "linux")]
fn scope_fs_path(cgroup_line: &str) -> Option<PathBuf> {
  let rel = cgroup_line.trim().strip_prefix("0::")?;
  Some(PathBuf::from("/sys/fs/cgroup").join(rel.trim_start_matches('/')))
}

/// Skip unless a real per-run scope can be made here (no user systemd on some CI).
#[cfg(target_os = "linux")]
fn cgroup_available() -> bool {
  landlock_active() && python().is_some() && {
    let mut probe = std::process::Command::new("/bin/true");
    probe.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null());
    match super::cgroup::spawn_confined_forced(probe, &ResourceLimits::default()) {
      Ok((mut c, super::cgroup::Mechanism::Cgroup, unit)) => {
        let _ = c.wait();
        if let Some(u) = unit { super::cgroup::stop_run(c.id()); let _ = u; }
        true
      }
      Ok((mut c, _, _)) => { let _ = c.wait(); false }
      Err(_) => false,
    }
  }
}

/// By construction the run is inside its scope before it executes: `start_scope_and_confirm` reads `/proc/<pid>/cgroup`
/// and only releases the held child once it names the scope, so the learner's first instruction already runs under
/// the caps. The learner itself cannot read `/proc` (our Landlock ruleset denies it — asserted here too), so the
/// proof is the parent reading the child's cgroup while the learner runs: it names the scope for the whole run. The
/// behavioural proof that the cap holds from instruction one is the fork-bomb test below (stopped from the first fork).
#[cfg(target_os = "linux")]
#[test]
fn the_run_is_inside_its_scope_while_it_executes() {
  if !cgroup_available() {
    eprintln!("[skip] no user-systemd cgroup here");
    return;
  }
  let ws = workspace("cg_inside");
  // First action: write a marker to the (writable) workspace, so the test knows the learner is executing; also try to
  // read /proc/self/cgroup to show the sandbox denies it. Then sleep so the parent can read the child's cgroup.
  let script = "import time\nopen('started','w').write('x')\ntry:\n    open('/proc/self/cgroup').read(); print('PROC_READABLE')\nexcept OSError:\n    print('proc_denied')\ntime.sleep(3)\n";
  let limits = ResourceLimits { wall_secs: 15, ..Default::default() };
  let cmd = confined_cmd(&ws, script, &limits);
  let (mut child, mech, unit) = super::cgroup::spawn_confined_forced(cmd, &limits).unwrap();
  let pid = child.id();
  let unit = unit.unwrap();
  // Wait until the learner has started executing (its first action wrote the marker).
  let up = std::time::Instant::now() + std::time::Duration::from_secs(10);
  while !ws.join("started").is_file() && std::time::Instant::now() < up {
    std::thread::sleep(std::time::Duration::from_millis(20));
  }
  let started = ws.join("started").is_file();
  // The parent reads the child's cgroup: it must name the scope the whole time the learner runs.
  let line = cgroup_line(pid);
  let out = {
    let mut buf = Vec::new();
    let mut so = child.stdout.take().unwrap();
    let _ = std::io::Read::read_to_end(&mut so, &mut buf);
    String::from_utf8_lossy(&buf).into_owned()
  };
  let _ = child.wait();
  super::cgroup::stop_run(pid);
  let _ = std::fs::remove_dir_all(&ws);
  assert_eq!(mech, super::cgroup::Mechanism::Cgroup);
  assert!(started, "the learner never started executing");
  let stem = unit.trim_end_matches(".scope");
  assert!(line.contains(stem), "the running learner must be inside its scope {stem}, saw: {line}");
  assert!(out.contains("proc_denied"), "the learner must not be able to read /proc inside the sandbox: {out}");
}

/// A run that exits immediately leaves no active scope behind: once its one process is gone the scope is collected
/// (CollectMode) and `stop_run` collects it promptly. The old post-spawn move left such scopes active with Tasks: 0.
#[cfg(target_os = "linux")]
#[test]
fn an_immediate_exit_leaves_no_active_scope() {
  if !cgroup_available() {
    eprintln!("[skip] no user-systemd cgroup here");
    return;
  }
  let ws = workspace("cg_exit");
  let cmd = confined_cmd(&ws, "pass", &ResourceLimits { wall_secs: 15, ..Default::default() });
  let (child, mech, unit) = super::cgroup::spawn_confined_forced(cmd, &ResourceLimits { wall_secs: 15, ..Default::default() }).unwrap();
  let pid = child.id();
  let _ = child.wait_with_output().unwrap();
  assert_eq!(mech, super::cgroup::Mechanism::Cgroup);
  let unit = unit.unwrap();
  super::cgroup::stop_run(pid);
  // Give systemd a moment to collect it, then assert it is not active.
  let mut active = true;
  for _ in 0..40 {
    let state = std::process::Command::new("systemctl")
      .args(["--user", "show", "-p", "ActiveState", "--value", &unit])
      .output()
      .ok()
      .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
      .unwrap_or_default();
    if state.is_empty() || state == "inactive" || state == "failed" || state == "dead" {
      active = false;
      break;
    }
    std::thread::sleep(std::time::Duration::from_millis(75));
  }
  let _ = std::fs::remove_dir_all(&ws);
  assert!(!active, "an immediately-exiting run left its scope {unit} active");
}

/// A bounded fork bomb is stopped by the scope's `pids.max` from its FIRST fork, because the run is already inside
/// the scope when it starts. `extra_procs` is small so `pids.max` (= extra_procs + 128) is well under the bound; the
/// program counts its forks and stops at the bound, which it must never reach.
#[cfg(target_os = "linux")]
#[test]
fn a_fork_bomb_is_stopped_by_pids_max_from_the_first_fork() {
  if !cgroup_available() {
    eprintln!("[skip] no user-systemd cgroup here");
    return;
  }
  let bound = 300usize;
  // pids.max = 16 + 128 = 144, far under the bound and under the outer suite scope's TasksMax.
  let limits = ResourceLimits { wall_secs: 15, extra_procs: 16, ..Default::default() };
  let ws = workspace("cg_fork");
  let script = format!(
    r#"
import os, sys, time
BOUND = {bound}
made = 0
for _ in range(BOUND):
    try:
        pid = os.fork()
    except OSError:
        print("stopped after", made); sys.exit(0)
    if pid == 0:
        time.sleep(3); os._exit(0)
    made += 1
print("REACHED BOUND", made)
"#
  );
  let cmd = confined_cmd(&ws, &script, &limits);
  let (child, mech, unit) = super::cgroup::spawn_confined_forced(cmd, &limits).unwrap();
  let pid = child.id();
  let out = child.wait_with_output().unwrap();
  super::cgroup::stop_run(pid);
  if let Some(u) = &unit { let _ = u; }
  let _ = std::fs::remove_dir_all(&ws);
  assert_eq!(mech, super::cgroup::Mechanism::Cgroup);
  let text = format!("{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
  assert!(text.contains("stopped after"), "the fork bomb was not stopped by pids.max:\n{text}");
  assert!(!text.contains("REACHED BOUND"), "the fork bomb reached its bound — pids.max did not hold from the first fork:\n{text}");
  let made: usize = text.lines().find_map(|l| l.strip_prefix("stopped after ")).and_then(|n| n.trim().parse().ok()).unwrap_or(usize::MAX);
  assert!(made < bound && made <= 160, "{made} forks succeeded under pids.max=144");
}

/// The scope's memory peak is non-zero for a run that allocates — proof the learner process really ran INSIDE the
/// scope (the bug the coordinator found was a scope whose peak stayed 0B because the process never entered it).
#[cfg(target_os = "linux")]
#[test]
fn the_scope_memory_peak_is_nonzero_for_an_allocating_run() {
  if !cgroup_available() {
    eprintln!("[skip] no user-systemd cgroup here");
    return;
  }
  let ws = workspace("cg_peak");
  // Hold ~120 MiB of really-resident bytes, print a marker, then wait so the test can read the scope's peak.
  let script = "import sys,time\nb=bytearray(b'\\xa5'*(120*1024*1024))\nprint('held',flush=True)\ntime.sleep(3)\n";
  let limits = ResourceLimits { wall_secs: 15, address_space_mb: 1024, ..Default::default() };
  let cmd = confined_cmd(&ws, script, &limits);
  let (mut child, mech, _unit) = super::cgroup::spawn_confined_forced(cmd, &limits).unwrap();
  let pid = child.id();
  // Wait for the marker so the allocation has happened, then read the scope's memory accounting.
  let mut out = child.stdout.take().unwrap();
  let mut buf = [0u8; 16];
  let _ = std::io::Read::read(&mut out, &mut buf);
  let path = scope_fs_path(&cgroup_line(pid));
  let peak = path.as_ref().and_then(|p| std::fs::read_to_string(p.join("memory.peak")).ok())
    .or_else(|| path.as_ref().and_then(|p| std::fs::read_to_string(p.join("memory.current")).ok()))
    .and_then(|s| s.trim().parse::<u64>().ok())
    .unwrap_or(0);
  let _ = child.wait();
  super::cgroup::stop_run(pid);
  let _ = std::fs::remove_dir_all(&ws);
  assert_eq!(mech, super::cgroup::Mechanism::Cgroup);
  assert!(peak >= 50 * 1024 * 1024, "the scope's memory peak was {peak} B — the run did not execute inside the scope");
}

/// The start-up sweep stops empty `journeyman-run-*.scope` units a dead instance left. Make a leftover: a scope with
/// systemd's default CollectMode around a sleeper, then SIGKILL the sleeper so the scope lingers (an empty scope is
/// not auto-collected without `inactive-or-failed`), and assert the sweep removes it.
#[cfg(target_os = "linux")]
#[test]
fn the_startup_sweep_stops_leftover_empty_scopes() {
  if !cgroup_available() {
    eprintln!("[skip] no user-systemd cgroup here");
    return;
  }
  let listed = |unit: &str| -> bool {
    std::process::Command::new("systemctl")
      .args(["--user", "list-units", "--all", "--plain", "--no-legend", "--no-pager", unit])
      .output()
      .map(|o| String::from_utf8_lossy(&o.stdout).contains(unit))
      .unwrap_or(false)
  };
  let mut sleeper = std::process::Command::new("/bin/sleep").arg("300")
    .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
    .spawn().unwrap();
  let unit = format!("journeyman-run-sweep-{}.scope", sleeper.id());
  // No CollectMode: the default is `inactive`, which does NOT collect a `failed` empty scope — so it lingers.
  let made = std::process::Command::new("busctl")
    .args(["--user", "call", "org.freedesktop.systemd1", "/org/freedesktop/systemd1",
      "org.freedesktop.systemd1.Manager", "StartTransientUnit", "ssa(sv)a(sa(sv))",
      &unit, "fail", "1", "PIDs", "au", "1", &sleeper.id().to_string(), "0"])
    .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
    .status().map(|s| s.success()).unwrap_or(false);
  if !made {
    let _ = sleeper.kill(); let _ = sleeper.wait();
    eprintln!("[skip] could not create a leftover scope here");
    return;
  }
  // SIGKILL the only process so the scope empties and lingers.
  let _ = sleeper.kill();
  let _ = sleeper.wait();
  std::thread::sleep(std::time::Duration::from_millis(300));
  let before = listed(&unit);
  let n = super::cgroup::sweep_empty_scopes();
  // Give systemd a moment to finish collecting.
  let mut gone = false;
  for _ in 0..40 {
    if !listed(&unit) { gone = true; break; }
    std::thread::sleep(std::time::Duration::from_millis(75));
  }
  assert!(gone, "the sweep must leave no {unit}");
  if before {
    assert!(n >= 1, "the sweep must have counted the leftover it stopped");
  }
}

/// The aggregate memory cap holds across several processes, which the per-process `RLIMIT_AS` alone would not: three
/// 200 MiB processes cannot all live under a 256 MiB scope cap.
#[cfg(target_os = "linux")]
#[test]
fn a_cgroup_caps_the_whole_runs_memory() {
  if !cgroup_available() {
    eprintln!("[skip] no user-systemd cgroup here");
    return;
  }
  let ws = workspace("cg_mem");
  // Per-process RLIMIT_AS set high (2 GiB) so one process could hold 200 MiB freely; only the 256 MiB aggregate stops
  // three of them. address_space_mb drives both the per-process AS and the scope's memory.max here.
  let limits = ResourceLimits { wall_secs: 20, address_space_mb: 256, ..Default::default() };
  let script = r#"
import os, time
CHUNK = 200 * 1024 * 1024
kids = []
for i in range(3):
    pid = os.fork()
    if pid == 0:
        try:
            buf = bytearray(b"\xa5" * CHUNK); time.sleep(3); os._exit(0)
        except MemoryError:
            os._exit(42)
    kids.append(pid)
alive = 0
for pid in kids:
    _, st = os.waitpid(pid, 0)
    if os.WIFEXITED(st) and os.WEXITSTATUS(st) == 0:
        alive += 1
print("held", alive)
"#;
  let cmd = confined_cmd(&ws, script, &limits);
  let (child, mech, _unit) = super::cgroup::spawn_confined_forced(cmd, &limits).unwrap();
  let pid = child.id();
  let out = child.wait_with_output().unwrap();
  super::cgroup::stop_run(pid);
  let _ = std::fs::remove_dir_all(&ws);
  assert_eq!(mech, super::cgroup::Mechanism::Cgroup);
  let text = format!("{}\n{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
  assert!(!text.contains("held 3"), "three processes held 600 MiB under a 256 MiB cgroup cap:\n{text}");
}

/// A measurement, not a check (run it with `--ignored --nocapture`): what the per-run systemd scope adds to a short
/// run, end to end through `run_sandboxed_command_with` (confine before exec, run, stop the scope), against the same
/// run with the scope off. Prints the median of 25 runs of `python -c pass` each way.
#[cfg(target_os = "linux")]
#[test]
#[ignore]
fn scope_overhead_report() {
  if !cgroup_available() {
    eprintln!("[skip] no user-systemd cgroup here");
    return;
  }
  let ws = workspace("cg_overhead");
  let limits = ResourceLimits { wall_secs: 15, ..Default::default() };
  let median = |mut v: Vec<f64>| {
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    v[v.len() / 2]
  };
  let mut plain = Vec::new();
  let mut scoped = Vec::new();
  for _ in 0..25 {
    let cmd = wrap_sandboxed_command_in(python().unwrap(), &["-c".into(), "pass".into()], &ws, &[], &[], &limits, false, None);
    let t = std::time::Instant::now();
    let _ = run_sandboxed_command_with(cmd, &limits, 4096).unwrap();
    plain.push(t.elapsed().as_secs_f64() * 1000.0);
  }
  super::cgroup::enable();
  for _ in 0..25 {
    let cmd = wrap_sandboxed_command_in(python().unwrap(), &["-c".into(), "pass".into()], &ws, &[], &[], &limits, false, None);
    let t = std::time::Instant::now();
    let _ = run_sandboxed_command_with(cmd, &limits, 4096).unwrap();
    scoped.push(t.elapsed().as_secs_f64() * 1000.0);
  }
  let (p, s) = (median(plain), median(scoped));
  eprintln!("SCOPE-OVERHEAD plain {p:.0} ms, scoped {s:.0} ms, added {:.0} ms", s - p);
  let _ = std::fs::remove_dir_all(&ws);
}

/// In serve mode a learner's client reaches loopback learner ports only. Landlock confines a connect's port, not its
/// address, so a run could open a connection to port 7870 to 7899 on any host (measured: a SYN for 1.1.1.1:7880 left the
/// machine), a way out for anything it could read. Here a listener the test holds on every interface, on a learner
/// port, stands in for a machine on the LAN: through this host's LAN address and through an IPv4-mapped LAN address the
/// run's connect is refused (EACCES) and the listener accepts nothing, also while a thread rewrites the address being
/// connected between loopback and the LAN. A documentation address is refused without a packet. The run's own server
/// is still reached over loopback, by a blocking connect, a non-blocking one (asyncio's), and an IPv4-mapped one.
#[cfg(target_os = "linux")]
#[test]
fn a_learner_client_connects_only_to_loopback_learner_ports() {
  if !supervised_tests_can_run() || landlock::abi_version() < 4 {
    eprintln!("[skip] needs Landlock ABI 4, seccomp, /usr/bin/python3 and ptrace-level access to children");
    return;
  }
  let Some(lan) = lan_address() else {
    eprintln!("[skip] no LAN address on this host");
    return;
  };
  // The stand-in for another machine: every interface, a learner port, outside the sandbox.
  let host = (7870..=7899).find_map(|p| std::net::TcpListener::bind(("0.0.0.0", p)).ok()).expect("a free learner port");
  let host_port = host.local_addr().unwrap().port();
  host.set_nonblocking(true).unwrap();
  let ws = workspace("connect_supervised");
  let script = format!(r#"
import asyncio, ctypes, socket, struct, threading
LAN, HOST_PORT = "{lan}", {host_port}
def probe(name, fn):
    try:
        r = fn(); print(name, "ALLOWED", r if r is not None else "", flush=True)
    except OSError as e:
        print(name, "refused", e.errno, flush=True)
srv = None
for port in range(7870, 7900):
    s = socket.socket()
    try:
        s.bind(("127.0.0.1", port)); srv = s; break
    except OSError:
        s.close()
srv.listen(64)
PORT = srv.getsockname()[1]
def accept_all():
    while True:
        try:
            c, _ = srv.accept(); c.sendall(b"hi"); c.close()
        except OSError:
            return
threading.Thread(target=accept_all, daemon=True).start()
def fetch(addr, family=socket.AF_INET):
    c = socket.socket(family, socket.SOCK_STREAM); c.settimeout(3); c.connect(addr)
    got = c.recv(2); c.close(); return got
probe("loopback_blocking", lambda: fetch(("127.0.0.1", PORT)))
probe("loopback_mapped", lambda: fetch(("::ffff:127.0.0.1", PORT, 0, 0), socket.AF_INET6))
async def nb():
    r, w = await asyncio.open_connection("127.0.0.1", PORT)
    got = await r.read(2); w.close(); return got
probe("loopback_nonblocking", lambda: asyncio.run(nb()))
probe("lan", lambda: fetch((LAN, HOST_PORT)))
probe("lan_mapped", lambda: fetch(("::ffff:" + LAN, HOST_PORT, 0, 0), socket.AF_INET6))
probe("testnet", lambda: fetch(("192.0.2.1", 7880)))
probe("loopback_other_port", lambda: fetch(("127.0.0.1", 8081)))
# Race: the address is rewritten between loopback and the LAN while connect reads it.
libc = ctypes.CDLL(None, use_errno=True)
def sin(ip, port): return struct.pack("=H", socket.AF_INET) + struct.pack("!H", port) + socket.inet_aton(ip) + bytes(8)
good, bad = sin("127.0.0.1", PORT), sin(LAN, HOST_PORT)
buf = ctypes.create_string_buffer(good, 16)
stop = False
def flip():
    while not stop:
        ctypes.memmove(buf, bad, 16); ctypes.memmove(buf, good, 16)
t = threading.Thread(target=flip, daemon=True); t.start()
ok = refused = 0
for _ in range(300):
    s = socket.socket()
    if libc.connect(s.fileno(), buf, 16) == 0:
        ok += 1
    else:
        refused += 1
    s.close()
stop = True; t.join()
print("race connected", ok, "refused", refused, flush=True)
"#);
  let stats = std::sync::Arc::new(supervise::Stats::default());
  let out = run_python_supervised(&ws, &script, &ResourceLimits { wall_secs: 40, ..Default::default() }, false, Some(stats.clone()), false, true);
  let mut reached_host = 0;
  while host.accept().is_ok() {
    reached_host += 1;
  }
  let _ = std::fs::remove_dir_all(&ws);
  let text = format!("{}\n{}\nstats {stats:?}\nhost accepted {reached_host}", out.stdout, out.stderr);
  for allowed in ["loopback_blocking ALLOWED b'hi'", "loopback_mapped ALLOWED b'hi'", "loopback_nonblocking ALLOWED b'hi'"] {
    assert!(text.contains(allowed), "{allowed}:\n{text}");
  }
  for refused in ["lan refused 13", "lan_mapped refused 13", "testnet refused 13", "loopback_other_port refused 13"] {
    assert!(text.contains(refused), "{refused}:\n{text}");
  }
  assert_eq!(reached_host, 0, "no connection from the run reached the stand-in machine:\n{text}");
  assert!(text.contains("race connected"), "{text}");
}

/// A file's times and extended attributes, which Landlock has no right for: a run could set the modification time of
/// any file the user owns (measured: an outside file set to 1970) and write `user.*` attributes on it. Both are refused
/// outside the workspace, by path, through a workspace symlink and through a descriptor of a read-only toolchain file;
/// inside, `os.utime`, `touch`, `shutil.copy2` (which copies times and attributes), a symlink's own times and `futimens`
/// work.
#[cfg(target_os = "linux")]
#[test]
fn a_run_cannot_change_times_or_attributes_outside_the_workspace() {
  if !supervised_tests_can_run() {
    eprintln!("[skip] needs Landlock, seccomp, /usr/bin/python3 and ptrace-level access to children");
    return;
  }
  let outside = crate::test_support::unique_dir("utime_canary");
  let canary = outside.join("private.txt");
  std::fs::write(&canary, "canary").unwrap();
  let before = std::fs::metadata(&canary).unwrap().modified().unwrap();
  let toolchain = crate::test_support::unique_dir("utime_toolchain");
  let tool = toolchain.join("mod.py");
  std::fs::write(&tool, "x = 1\n").unwrap();
  let tool_before = std::fs::metadata(&tool).unwrap().modified().unwrap();
  let ws = workspace("utime_supervised");
  let script = format!(r#"
import os, pathlib, shutil
CANARY, TOOL = r"{canary}", r"{tool}"
def probe(name, fn):
    try:
        r = fn(); print(name, "ALLOWED", r if r is not None else "", flush=True)
    except OSError as e:
        print(name, "refused", e.errno, flush=True)
probe("outside_utime", lambda: os.utime(CANARY, (0, 0)))
probe("outside_utime_now", lambda: os.utime(CANARY))
os.symlink(CANARY, "to_canary")
probe("outside_through_link", lambda: os.utime("to_canary", (0, 0)))
fd = os.open(TOOL, os.O_RDONLY)
probe("toolchain_by_fd", lambda: os.utime(fd, (0, 0)))
probe("outside_setxattr", lambda: os.setxattr(CANARY, "user.jm", b"x"))
pathlib.Path("a.txt").write_text("a")
probe("inside_utime", lambda: (os.utime("a.txt", (1000, 2000)), os.stat("a.txt").st_mtime)[1])
probe("inside_touch", lambda: pathlib.Path("a.txt").touch())
probe("inside_copy2", lambda: (os.utime("a.txt", (1000, 3000)), shutil.copy2("a.txt", "b.txt"), os.stat("b.txt").st_mtime)[2])
os.symlink("a.txt", "link")
probe("inside_symlink_nofollow", lambda: os.utime("link", (5, 6), follow_symlinks=False))
wfd = os.open("a.txt", os.O_RDWR)
probe("inside_futimens", lambda: (os.utime(wfd, (7, 8)), os.stat("a.txt").st_mtime)[1])
probe("inside_setxattr", lambda: os.setxattr("a.txt", "user.jm", b"x"))
"#, canary = canary.display(), tool = tool.display());
  let stats = std::sync::Arc::new(supervise::Stats::default());
  let out = run_python_supervised_ro(&ws, &script, &ResourceLimits { wall_secs: 30, ..Default::default() }, false, Some(stats.clone()), false, false, std::slice::from_ref(&toolchain));
  let after = std::fs::metadata(&canary).unwrap().modified().unwrap();
  let tool_after = std::fs::metadata(&tool).unwrap().modified().unwrap();
  let _ = std::fs::remove_dir_all(&outside);
  let _ = std::fs::remove_dir_all(&toolchain);
  let _ = std::fs::remove_dir_all(&ws);
  let text = format!("{}\n{}\nstats {stats:?}", out.stdout, out.stderr);
  for refused in ["outside_utime refused 1", "outside_utime_now refused 1", "outside_through_link refused 1", "toolchain_by_fd refused 1", "outside_setxattr refused 1", "inside_setxattr refused 1"] {
    assert!(text.contains(refused), "{refused}:\n{text}");
  }
  for allowed in ["inside_utime ALLOWED 2000.0", "inside_touch ALLOWED", "inside_copy2 ALLOWED 3000.0", "inside_symlink_nofollow ALLOWED", "inside_futimens ALLOWED 8.0"] {
    assert!(text.contains(allowed), "{allowed}:\n{text}");
  }
  assert_eq!(before, after, "the outside file's time is unchanged:\n{text}");
  assert_eq!(tool_before, tool_after, "the toolchain file's time is unchanged:\n{text}");
}

/// A free port of the learner range on the host's loopback (the Landlock sandbox shares it), from the top so the ch21
/// port and the ports other tests scan from the bottom are taken last.
#[cfg(target_os = "linux")]
fn free_learner_port() -> u16 {
  LOOPBACK_PORTS.rev().find(|p| std::net::TcpListener::bind(("127.0.0.1", *p)).is_ok()).expect("a free port in the learner range")
}

/// Serve mode, end to end through the app's own serve path: `serve::start` with `cargo_serve_invocation`, the assembly
/// `serve::start_cargo` passes (here `/usr/bin/python3 run` stands in for `cargo run`, the same program and argv slots,
/// so no toolchain is needed). The learner's server binds loopback on a learner port and a connection from outside the
/// sandbox reaches it; the same server is refused a bind to this host's LAN address and to a port outside the range,
/// and is not reachable through the LAN address. Until 2026-11-14 serve used the no-sockets assembly and the ch21
/// server's `bind 127.0.0.1:7878` failed with `PermissionDenied`.
#[cfg(target_os = "linux")]
#[test]
fn serve_mode_runs_a_learner_server_on_loopback_and_nowhere_else() {
  if !supervised_tests_can_run() || landlock::abi_version() < 4 {
    eprintln!("[skip] needs Landlock ABI 4, seccomp, /usr/bin/python3 and ptrace-level access to children");
    return;
  }
  let lan = lan_address();
  let lan_text = lan.map(|ip| ip.to_string()).unwrap_or_else(|| "203.0.113.7".into());
  let ws = workspace("serve_mode");
  let port = free_learner_port();
  // `serve::start` runs `<program> run` in the workspace on this path, so the server is the workspace's file `run`.
  std::fs::write(ws.join("run"), format!(r#"
import socket
def probe(name, fn):
    try:
        fn(); print(name, "ALLOWED", flush=True)
    except OSError as e:
        print(name, "refused", e.errno, flush=True)
def bind(host, port):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind((host, port)); return s
probe("lan_bind", lambda: bind("{lan_text}", {port}))
probe("port_8080", lambda: bind("127.0.0.1", 8080))
probe("port_7900", lambda: bind("127.0.0.1", 7900))
srv = bind("127.0.0.1", {port}); srv.listen(8)
print("listening", srv.getsockname(), flush=True)
while True:
    c, _ = srv.accept(); c.sendall(b"hi"); c.close()
"#)).unwrap();
  let req = crate::execution::serve::ServeRequest { package: None, port };
  let started = crate::execution::serve::start(&ws, &req, python().unwrap(), |program, argv| {
    crate::execution::cargo_serve_invocation(&ws, program, None, argv)
  });
  let connect = |ip: std::net::Ipv4Addr| -> Result<Vec<u8>, String> {
    use std::io::Read;
    let addr = std::net::SocketAddr::from((ip, port));
    let mut c = std::net::TcpStream::connect_timeout(&addr, std::time::Duration::from_secs(2)).map_err(|e| e.to_string())?;
    c.set_read_timeout(Some(std::time::Duration::from_secs(2))).ok();
    let mut got = Vec::new();
    let _ = c.read_to_end(&mut got);
    Ok(got)
  };
  let mut via_loopback = Err("never tried".to_string());
  if started.is_ok() {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    while std::time::Instant::now() < deadline {
      via_loopback = connect(std::net::Ipv4Addr::LOCALHOST);
      if via_loopback.as_deref() == Ok(b"hi".as_slice()) {
        break;
      }
      std::thread::sleep(std::time::Duration::from_millis(100));
    }
  }
  let via_lan = lan.map(connect);
  let stopped = crate::execution::serve::stop(Some(port)).unwrap_or_else(|e| e);
  let _ = std::fs::remove_dir_all(&ws);
  let text = format!("start {started:?}\n{stopped}\nloopback {via_loopback:?} lan {via_lan:?}");
  assert!(started.is_ok(), "serve starts:\n{text}");
  assert_eq!(via_loopback.as_deref(), Ok(b"hi".as_slice()), "the server answers through loopback:\n{text}");
  assert!(text.contains(&format!("listening ('127.0.0.1', {port})")), "the server bound loopback on its learner port:\n{text}");
  assert!(text.contains("lan_bind refused 13"), "a bind to the LAN address is EACCES:\n{text}");
  assert!(text.contains("port_8080 refused 13"), "a port outside the learner range is EACCES:\n{text}");
  assert!(text.contains("port_7900 refused 13"), "the port just past the range is EACCES:\n{text}");
  match via_lan {
    Some(r) => assert!(r.is_err(), "the server must NOT answer through the LAN address:\n{text}"),
    None => eprintln!("[note] no LAN address on this host; the off-loopback connect was not tried"),
  }
}

/// An ordinary cargo command (`cargo_sandbox_invocation`, every command but serve) still gets no sockets: not on a
/// learner port, not anywhere. Serve's allowance is serve's alone.
#[cfg(target_os = "linux")]
#[test]
fn an_ordinary_cargo_run_has_no_sockets() {
  if !landlock_active() || landlock::abi_version() < 4 || python().is_none() || seccomp::filter_program().is_none() {
    eprintln!("[skip] needs Landlock ABI 4, seccomp and /usr/bin/python3");
    return;
  }
  let ws = workspace("ordinary_no_sockets");
  let port = free_learner_port();
  let script = format!(r#"
import socket
for name, family, kind in [("tcp4", socket.AF_INET, socket.SOCK_STREAM), ("tcp6", socket.AF_INET6, socket.SOCK_STREAM),
                           ("udp", socket.AF_INET, socket.SOCK_DGRAM), ("unix", socket.AF_UNIX, socket.SOCK_STREAM)]:
    try:
        s = socket.socket(family, kind)
        if family == socket.AF_INET and kind == socket.SOCK_STREAM:
            s.bind(("127.0.0.1", {port})); s.listen(1)
        print(name, "ALLOWED", flush=True)
    except OSError as e:
        print(name, "refused", flush=True)
"#);
  let argv = vec!["-c".to_string(), script];
  let cmd = crate::execution::cargo_sandbox_invocation(&ws, python().unwrap(), None, &argv);
  let limits = ResourceLimits::default();
  let out = run_sandboxed_command_with(cmd, &limits, 64 * 1024).unwrap();
  let _ = std::fs::remove_dir_all(&ws);
  let text = format!("{}\n{}", out.stdout, out.stderr);
  for name in ["tcp4", "tcp6", "udp", "unix"] {
    assert!(text.contains(&format!("{name} refused")), "an ordinary run gets no {name} socket:\n{text}");
  }
  assert!(!text.contains("ALLOWED"), "an ordinary run gets no socket at all:\n{text}");
}
