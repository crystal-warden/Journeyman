//! Starting a toolchain process inside the sandbox with its limits applied, separate from deciding which command to run.

use crate::ToolOutput;
use super::*;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

pub(crate) fn truncate_output(bytes: &[u8], max_bytes: usize) -> String {
  if bytes.len() <= max_bytes {
    String::from_utf8_lossy(bytes).to_string()
  } else {
    let truncated = String::from_utf8_lossy(&bytes[..max_bytes]).to_string();
    format!("{}\n[Output truncated: exceeded {}KB limit]", truncated, max_bytes / 1024)
  }
}

/// CreateProcess flag: the new console process gets a console with no window (it would otherwise open one, since the app
/// is a GUI process). Its children inherit that hidden console.
#[cfg(windows)]
pub(crate) const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(unix)]
pub fn apply_unix_rlimits(cmd: &mut std::process::Command, limits: &ResourceLimits) {
  use std::os::unix::process::CommandExt;
  let mem_limit = limits.address_space_mb * 1024 * 1024;
  let limit_address_space = limits.address_rlimit;
  let cpu_limit = limits.cpu_secs;
  let fsize_limit = limits.file_mb * 1024 * 1024;
  // RLIMIT_NPROC is checked against the REAL user's whole process count, so a flat low number would refuse the
  // learner's own already-running desktop. Count the user's processes now, in the parent (where allocation is fine),
  // and cap at that plus the run's margin: a fork bomb can then add only `extra_procs` processes before every
  // further `fork`/`clone` fails with EAGAIN. `None` when the count cannot be read, in which case no NPROC is set
  // (too low breaks a build, too high protects nothing) — the cgroup `pids.max` and the wall clock still apply.
  let nproc_limit = relative_nproc_limit(limits.extra_procs);
  // SAFETY: the closure runs in the forked child before exec, where only async-signal-safe work is allowed. It
  // allocates nothing, takes no lock and touches no shared state: integers copied in, stack structs, and
  // setrlimit, a plain system call. A failed setrlimit (asking above the inherited hard limit) leaves the inherited,
  // lower limit in force, so ignoring its result never loosens a limit.
  unsafe {
    cmd.pre_exec(move || {
      // 1. RLIMIT_AS: virtual memory limit (default 1 GB).
      // TODO (Mac run): Darwin's enforcement of RLIMIT_AS is not verified. XNU historically treats RLIMIT_AS as an
      // alias of RLIMIT_RSS and may not refuse the mapping the way Linux does; no test here exercises it on macOS.
      // Confirm on the Mac whether a 256 MB RLIMIT_AS actually fails a larger allocation; if it does not, add an RSS
      // watchdog for interactive runs. Do not assert macOS behaviour until it is measured on the machine.
      let rlim_mem = libc::rlimit {
        rlim_cur: mem_limit,
        rlim_max: mem_limit,
      };
      if limit_address_space {
        libc::setrlimit(libc::RLIMIT_AS, &rlim_mem);
      }

      // 2. RLIMIT_CPU: CPU seconds per process (default 10)
      let rlim_cpu = libc::rlimit {
        rlim_cur: cpu_limit,
        rlim_max: cpu_limit,
      };
      libc::setrlimit(libc::RLIMIT_CPU, &rlim_cpu);

      // 3. RLIMIT_FSIZE: max file output size (default 50 MB)
      let rlim_fsize = libc::rlimit {
        rlim_cur: fsize_limit,
        rlim_max: fsize_limit,
      };
      libc::setrlimit(libc::RLIMIT_FSIZE, &rlim_fsize);

      // 4. RLIMIT_NPROC: processes of the real user ID (fork-bomb bound). Relative, computed above.
      if let Some(n) = nproc_limit {
        let rlim_nproc = libc::rlimit { rlim_cur: n, rlim_max: n };
        libc::setrlimit(libc::RLIMIT_NPROC, &rlim_nproc);
      }

      Ok(())
    });
  }
}

/// `RLIMIT_NPROC` for a run: the user's current task count plus `margin`, or `None` if the count cannot be read.
/// Public for the containment tests, which assert the bound stops a bounded fork loop.
#[cfg(unix)]
pub fn relative_nproc_limit(margin: u64) -> Option<libc::rlim_t> {
  count_user_tasks().map(|count| (count + margin) as libc::rlim_t)
}

/// How many TASKS (threads, which is what `RLIMIT_NPROC` counts on Linux — not processes) the real user ID is running
/// now. Linux: the sum of `num_threads` across every `/proc/<pid>` owned by our uid. macOS: the kernel process table
/// filtered by uid (Darwin's per-uid limit counts processes). `None` when it cannot be read, so no NPROC is set
/// rather than one that is wrong. Counting processes instead of threads put the limit below the live count on a busy
/// machine and refused every `fork`.
#[cfg(target_os = "linux")]
fn count_user_tasks() -> Option<u64> {
  use std::os::unix::fs::MetadataExt;
  // SAFETY: getuid reads nothing of ours.
  let uid = unsafe { libc::getuid() };
  let dir = std::fs::read_dir("/proc").ok()?;
  let mut n = 0u64;
  for entry in dir.flatten() {
    if !entry.file_name().to_str().is_some_and(|s| s.bytes().all(|b| b.is_ascii_digit())) {
      continue;
    }
    if entry.metadata().map(|m| m.uid()).ok() != Some(uid) {
      continue;
    }
    // `num_threads` is field 20 of /proc/<pid>/stat; the fields after the parenthesised name start at the state
    // (field 3), so it sits at index 17 there. A process that exits mid-read is simply skipped.
    if let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) {
      if let Some(threads) = stat.rsplit(')').next().and_then(|rest| rest.split_whitespace().nth(17)).and_then(|t| t.parse::<u64>().ok()) {
        n += threads;
      } else {
        n += 1;
      }
    }
  }
  (n > 0).then_some(n)
}

#[cfg(all(unix, not(target_os = "linux")))]
fn count_user_tasks() -> Option<u64> {
  // SAFETY: proc_listallpids with a null buffer returns the count; the second call fills at most `buf.len()` pids;
  // proc_pidinfo fills a zeroed struct. All read only what they are given.
  unsafe {
    let n = libc::proc_listallpids(std::ptr::null_mut(), 0);
    if n <= 0 {
      return None;
    }
    let mut buf = vec![0i32; n as usize + 64];
    let got = libc::proc_listallpids(buf.as_mut_ptr() as *mut libc::c_void, (buf.len() * 4) as libc::c_int);
    if got <= 0 {
      return None;
    }
    let uid = libc::getuid();
    let mut count = 0u64;
    for &pid in buf.iter().take(got as usize).filter(|p| **p > 0) {
      let mut info: libc::proc_bsdinfo = std::mem::zeroed();
      let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
      if libc::proc_pidinfo(pid, libc::PROC_PIDTBSDINFO, 0, &mut info as *mut _ as *mut libc::c_void, size) == size
        && info.pbi_uid == uid
      {
        count += 1;
      }
    }
    (count > 0).then_some(count)
  }
}

#[cfg(not(unix))]
pub fn apply_unix_rlimits(_cmd: &mut std::process::Command, _limits: &ResourceLimits) {}

/// The niceness a background command runs at: the learner's programs, tests and the editor (nice 0) come first, and
/// the command still gets the CPU whenever they leave it idle.
pub const BACKGROUND_NICE: i32 = 10;

/// Run `cmd` behind the learner's own work: nice `BACKGROUND_NICE` on Linux and macOS, and on Linux also the idle
/// disk class, so it reads and writes only when no one else does; on Windows the below-normal priority class. Every
/// process the command starts inherits it (a sandbox wrapper such as bwrap or wincage, and what runs inside it).
/// Lowering one's own priority needs no privilege, so this never fails a run; a refused call leaves the default.
pub fn run_at_background_priority(cmd: &mut std::process::Command) {
  #[cfg(unix)]
  {
    use std::os::unix::process::CommandExt;
    // SAFETY: runs in the forked child before exec. It allocates nothing and takes no lock: two plain system calls
    // on the child itself (who = 0), whose results are ignored, since a refusal only leaves the inherited priority.
    unsafe {
      cmd.pre_exec(|| {
        libc::setpriority(libc::PRIO_PROCESS as _, 0, BACKGROUND_NICE);
        #[cfg(target_os = "linux")]
        {
          // ioprio_set(IOPRIO_WHO_PROCESS, 0, IOPRIO_PRIO_VALUE(IOPRIO_CLASS_IDLE, 0)); libc has no wrapper.
          const IOPRIO_WHO_PROCESS: libc::c_long = 1;
          const IOPRIO_CLASS_IDLE: libc::c_long = 3;
          const IOPRIO_CLASS_SHIFT: libc::c_long = 13;
          libc::syscall(libc::SYS_ioprio_set, IOPRIO_WHO_PROCESS, 0 as libc::c_long, IOPRIO_CLASS_IDLE << IOPRIO_CLASS_SHIFT);
        }
        Ok(())
      });
    }
  }
  #[cfg(windows)]
  {
    use std::os::windows::process::CommandExt;
    // A process created below normal passes that class to the processes it creates (CreateProcess).
    // `creation_flags` replaces the flags, so the no-window flag the sandbox set is set again here.
    const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x0000_4000;
    cmd.creation_flags(BELOW_NORMAL_PRIORITY_CLASS | CREATE_NO_WINDOW);
  }
  #[cfg(not(any(unix, windows)))]
  let _ = cmd;
}

pub fn run_sandboxed_command(
  cmd: std::process::Command,
  timeout: std::time::Duration,
  max_output_bytes: usize,
) -> Result<ToolOutput, String> {
  let limits = ResourceLimits { wall_secs: timeout.as_secs().max(1), ..Default::default() };
  run_sandboxed_command_with(cmd, &limits, max_output_bytes)
}

// Bound the in-memory capture so a runaway command that floods stdout/stderr cannot OOM the host:
// read at most a little past the display cap, then stop. The child then blocks on the full pipe and
// is reaped by the wall-clock timeout below; `truncate_output` trims the captured bytes to the cap.
fn read_pipe_capped<R: std::io::Read + Send + 'static>(
  handle: Option<R>,
  max_output_bytes: usize,
) -> std::thread::JoinHandle<Vec<u8>> {
  let capture_cap = max_output_bytes as u64 + 4096;
  std::thread::spawn(move || {
    let mut bytes = Vec::new();
    if let Some(out) = handle {
      let mut limited = std::io::Read::take(out, capture_cap);
      let _ = std::io::Read::read_to_end(&mut limited, &mut bytes);
    }
    bytes
  })
}

/// Wait for both pipe readers. A process the run left behind (in the background) keeps the pipes open, and joining
/// would wait for it: after a grace period the group is killed, which closes them.
fn join_readers(
  child: &std::process::Child,
  stdout_thread: std::thread::JoinHandle<Vec<u8>>,
  stderr_thread: std::thread::JoinHandle<Vec<u8>>,
) -> (Vec<u8>, Vec<u8>) {
  let grace = std::time::Instant::now() + std::time::Duration::from_secs(2);
  while !(stdout_thread.is_finished() && stderr_thread.is_finished()) {
    if std::time::Instant::now() >= grace {
      super::lifetime::kill_group(child.id());
      break;
    }
    std::thread::sleep(std::time::Duration::from_millis(20));
  }
  (stdout_thread.join().unwrap_or_default(), stderr_thread.join().unwrap_or_default())
}

fn wait_for_child_exit(
  child: &mut std::process::Child,
  timeout: std::time::Duration,
  stdout_thread: std::thread::JoinHandle<Vec<u8>>,
  stderr_thread: std::thread::JoinHandle<Vec<u8>>,
  max_output_bytes: usize,
  stop: Option<&AtomicBool>,
) -> Result<ToolOutput, String> {
  let start = std::time::Instant::now();
  let mut interrupted: Option<std::time::Instant> = None;
  loop {
    // The command has ended: end what it left running in its group before reaping it (its zombie keeps the group id
    // ours until then). A server or a sleeper a test started in the background used to outlive the run.
    #[cfg(unix)]
    if super::lifetime::leader_exited(child) {
      super::lifetime::kill_group(child.id());
    }
    match child.try_wait() {
      Ok(Some(status)) => {
        let stopped = interrupted.is_some();
        let (stdout_bytes, stderr_bytes) = join_readers(child, stdout_thread, stderr_thread);

        let stdout = truncate_output(&stdout_bytes, max_output_bytes);
        let stderr = truncate_output(&stderr_bytes, max_output_bytes);

        return Ok(ToolOutput {
          success: status.success() && !stopped,
          stdout,
          stderr,
          code: status.code().unwrap_or(-1),
          stopped,
        });
      }
      Ok(None) => {
        if start.elapsed() >= timeout {
          // The whole group, before the child is reaped: killing the child alone left rustc, a linker or a learner's
          // subprocess running past the time limit, holding the pipes, so the command never returned.
          super::lifetime::kill_group(child.id());
          let _ = child.kill();
          let _ = child.wait();
          let _ = join_readers(child, stdout_thread, stderr_thread);
          return Ok(ToolOutput {
            success: false,
            stdout: String::new(),
            stderr: format!("Execution timed out: exceeded {} second wall-clock limit.", timeout.as_secs()),
            code: -1,
            stopped: false,
          });
        }
        // Stop (Ctrl+C), as on the interactive path: SIGINT to the whole group, then the kill after the grace period
        // for a run that ignores it. Elsewhere there is no SIGINT to send, so the group is killed at once.
        if stop.is_some_and(|f| f.load(Ordering::SeqCst)) {
          let first = *interrupted.get_or_insert_with(|| {
            #[cfg(unix)]
            // SAFETY: as in kill_group: a plain integer signal to a group the callers know is still alive.
            unsafe {
              libc::kill(-(child.id() as i32), libc::SIGINT);
            }
            std::time::Instant::now()
          });
          if first.elapsed() >= INTERRUPT_GRACE || cfg!(not(unix)) {
            super::lifetime::kill_group(child.id());
            let _ = child.kill();
            let _ = child.wait();
            let (stdout_bytes, stderr_bytes) = join_readers(child, stdout_thread, stderr_thread);
            return Ok(ToolOutput {
              success: false,
              stdout: truncate_output(&stdout_bytes, max_output_bytes),
              stderr: format!("{}\nStopped.\n", truncate_output(&stderr_bytes, max_output_bytes)),
              code: 130,
              stopped: true,
            });
          }
        }
        std::thread::sleep(poll_interval(start.elapsed()));
      }
      Err(e) => return Err(format!("Error waiting on child process: {}", e)),
    }
  }
}

/// How long to wait before looking at a running command again: a tenth of the time it has run so far, between 2 and 50
/// ms. A command that takes a fraction of a second (most of a lesson's runs and tests) is noticed within a few
/// milliseconds of ending instead of up to 50 ms later; one that runs long is looked at 20 times a second, as before.
pub(crate) fn poll_interval(elapsed: std::time::Duration) -> std::time::Duration {
  (elapsed / 10).clamp(std::time::Duration::from_millis(2), std::time::Duration::from_millis(50))
}

/// How long a run interrupted with Ctrl+C has to finish its clean-up before its group is killed.
pub(crate) const INTERRUPT_GRACE: std::time::Duration = std::time::Duration::from_secs(2);

/// The stop flags of the batch runs (a toolchain's tests and checks) that can be stopped by the tab that started them,
/// by run id. The interactive path has its own table (`SESSIONS`); a batch run has no session, so Stop found nothing.
static STOPPABLE: Mutex<BTreeMap<String, Arc<AtomicBool>>> = Mutex::new(BTreeMap::new());

/// Ask the batch run `run_id` to stop. False when no such run is going.
pub fn stop_batch(run_id: &str) -> bool {
  match STOPPABLE.lock().unwrap_or_else(|e| e.into_inner()).get(run_id) {
    Some(flag) => {
      flag.store(true, Ordering::SeqCst);
      true
    }
    None => false,
  }
}

/// Removes the run's entry when it ends, however it ends.
struct StoppableEntry(String);

impl Drop for StoppableEntry {
  fn drop(&mut self) {
    STOPPABLE.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.0);
  }
}

/// Run under an explicit budget: rlimits from `limits` and a wall-clock timeout of `limits.wall_secs`.
pub fn run_sandboxed_command_with(cmd: std::process::Command, limits: &ResourceLimits, max_output_bytes: usize) -> Result<ToolOutput, String> {
  run_sandboxed_command_stoppable(cmd, limits, max_output_bytes, None)
}

/// As `run_sandboxed_command_with`, and when `run_id` is given the run can be stopped with `stop_batch(run_id)`.
pub fn run_sandboxed_command_stoppable(
  mut cmd: std::process::Command,
  limits: &ResourceLimits,
  max_output_bytes: usize,
  run_id: Option<&str>,
) -> Result<ToolOutput, String> {
  apply_unix_rlimits(&mut cmd, limits);
  // Its own process group, so a timeout ends everything the command started, not only the command.
  #[cfg(unix)]
  {
    use std::os::unix::process::CommandExt;
    cmd.process_group(0);
  }
  let timeout = std::time::Duration::from_secs(limits.wall_secs);

  // stdin is CLOSED, deterministically. Inherited stdin meant a learner program calling `read_line` blocked forever
  // in a terminal-launched dev run but saw EOF in a packaged app — two different behaviors for the same code. The
  // terminal pane cannot type into a running process, so end-of-input is the honest, consistent answer everywhere.
  cmd
    .stdin(std::process::Stdio::null())
    .stdout(std::process::Stdio::piped())
    .stderr(std::process::Stdio::piped());

  // On Linux, spawn INTO the aggregate cgroup: the run is moved into its scope and confirmed there before it execs,
  // so memory.max/pids.max hold from the first instruction (or the run is refused where systemd was supposed to give
  // one). Elsewhere a plain spawn under the per-process rlimits; Windows joins the app's kill-on-close job.
  #[cfg(target_os = "linux")]
  let mut child = super::cgroup::spawn_confined(cmd, limits).map_err(|e| {
    if super::cgroup::is_confine_refusal(&e) { e.to_string() } else { format!("Failed to spawn process: {}", e) }
  })?;
  #[cfg(not(target_os = "linux"))]
  let mut child = {
    let child = cmd.spawn().map_err(|e| format!("Failed to spawn process: {}", e))?;
    #[cfg(windows)]
    super::lifetime::bind_child_after_spawn(child.id());
    child
  };
  let child_pid = child.id();
  let stop = Arc::new(AtomicBool::new(false));
  let _entry = run_id.map(|id| {
    STOPPABLE.lock().unwrap_or_else(|e| e.into_inner()).insert(id.to_string(), stop.clone());
    StoppableEntry(id.to_string())
  });

  let stdout_thread = read_pipe_capped(child.stdout.take(), max_output_bytes);
  let stderr_thread = read_pipe_capped(child.stderr.take(), max_output_bytes);

  let out = wait_for_child_exit(&mut child, timeout, stdout_thread, stderr_thread, max_output_bytes, Some(&stop));
  // The run has ended: stop its scope promptly (CollectMode would also collect it once empty).
  #[cfg(target_os = "linux")]
  super::cgroup::stop_run(child_pid);
  let _ = child_pid;
  out
}


