//! Interactive runs: a learner's program that reads typed input.
//!
//! The ordinary runner closes stdin and returns when the process exits, which is right for checks and
//! gates (deterministic, no human in the loop) and wrong for the book's own chapter 2, whose guessing
//! game waits for a guess. An interactive session keeps stdin open, streams output as it arrives, and
//! lets the terminal send lines, end input, or stop the program.
//!
//! What stays the same: the program runs in the same sandbox, under the same rlimits, so the CPU budget
//! still stops a runaway loop in seconds. What changes: the wall clock, because a person is typing.
//! Up to MAX_SESSIONS sessions at once, one per terminal tab, each keyed by its run id ("default" for a caller
//! that names none); starting a second under the same id is refused until the first ends.

use super::output_flow;
use serde::Serialize;
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::process::{Child, ChildStdin};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// What the terminal hears from a running session.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum InteractiveEvent {
  /// A chunk of output as it arrived; `stream` is "stdout" or "stderr".
  Output {
    stream: String,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    run_id: Option<String>,
  },
  /// The program ended. Carries the whole (capped) output, so the lesson flow can read the run exactly
  /// as it reads a non-interactive one.
  Exit {
    success: bool,
    code: i32,
    stdout: String,
    stderr: String,
    timed_out: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    run_id: Option<String>,
  },
}

struct TrackedChild {
  child: Child,
  reaped: bool,
}

impl TrackedChild {
  fn new(child: Child) -> Self {
    Self { child, reaped: false }
  }

  /// Poll the leader for exit and kill its group before reaping it.
  fn try_wait_and_kill_group(&mut self) -> std::io::Result<Option<std::process::ExitStatus>> {
    if self.reaped {
      return self.child.try_wait();
    }
    let polled = crate::sandbox::lifetime::try_wait_and_kill_group(&mut self.child)?;
    if polled.is_some() {
      self.reaped = true;
    }
    Ok(polled)
  }
}

struct Session {
  child: Arc<Mutex<TrackedChild>>,
  /// Shared so a write happens outside the sessions lock: a program not reading its input fills the pipe, and a
  /// write blocked while holding the lock held up Stop and every other tab with it.
  stdin: Option<Arc<Mutex<ChildStdin>>>,
}

static SESSIONS: Mutex<BTreeMap<String, Session>> = Mutex::new(BTreeMap::new());

/// How many programs may run at once: the terminal's tabs (three). The front end never opens more, and the back end
/// holds the line itself, so no caller can fill the machine with sandboxed processes.
const MAX_SESSIONS: usize = 3;

/// The session a call names, or, when it names none, the "default" one or the only one running.
fn pick<'a>(sessions: &'a mut BTreeMap<String, Session>, run_id: Option<&str>) -> Result<&'a mut Session, String> {
  match run_id {
    Some(id) => sessions.get_mut(id).ok_or_else(|| "no program is running".into()),
    None if sessions.contains_key("default") => Ok(sessions.get_mut("default").expect("checked")),
    None if sessions.len() == 1 => Ok(sessions.values_mut().next().expect("one")),
    None if sessions.is_empty() => Err("no program is running".into()),
    None => Err("multiple programs are running; specify run_id".into()),
  }
}

const CAPTURE_CAP: usize = 256 * 1024;

/// Tests that start sessions hold this, because there is one session slot by design.
#[cfg(test)]
pub static TEST_SERIAL: Mutex<()> = Mutex::new(());

pub fn is_running() -> bool {
  !SESSIONS.lock().unwrap_or_else(|e| e.into_inner()).is_empty()
}

pub fn is_running_id(run_id: &str) -> bool {
  SESSIONS.lock().unwrap_or_else(|e| e.into_inner()).contains_key(run_id)
}

/// One reader thread per stream reads the pipe and hands what it read to that stream's `Coalescer`, whose flusher thread
/// sends it on in batches under the run's byte budget (output_flow.rs). The returned handles are the readers and the
/// flushers, so joining them means every batch has been sent.
fn spawn_readers(
  run_id: Option<String>,
  streams: [(&'static str, Option<Box<dyn Read + Send>>); 2],
  captured: &[Arc<Mutex<String>>; 2],
  budget: &Arc<output_flow::RunBudget>,
  emit: Arc<dyn Fn(InteractiveEvent) + Send + Sync>,
) -> Vec<std::thread::JoinHandle<()>> {
  let mut readers = Vec::new();
  for (i, (name, stream)) in streams.into_iter().enumerate() {
    let Some(mut stream) = stream else { continue };
    let coalescer =
      output_flow::Coalescer::new(name, run_id.clone(), emit.clone(), budget.clone(), captured[i].clone(), CAPTURE_CAP);
    let flusher = coalescer.clone();
    readers.push(std::thread::spawn(move || flusher.run_flusher()));
    readers.push(std::thread::spawn(move || {
      let mut buf = [0u8; 4096];
      loop {
        match stream.read(&mut buf) {
          Ok(0) | Err(_) => break,
          Ok(n) => coalescer.push(&buf[..n]),
        }
      }
      coalescer.close();
    }));
  }
  readers
}

// The waiter: polls for exit, enforces the wall clock, then reports the exit once output is drained.
#[allow(clippy::too_many_arguments)] // internal waiter wiring passes each channel and guard explicitly
fn spawn_waiter(
  run_id: String,
  child: Arc<Mutex<TrackedChild>>,
  limits: &crate::sandbox::ResourceLimits,
  readers: Vec<std::thread::JoinHandle<()>>,
  captured: [Arc<Mutex<String>>; 2],
  budget: Arc<output_flow::RunBudget>,
  emit: Arc<dyn Fn(InteractiveEvent) + Send + Sync>,
  disk_guard: Option<crate::sandbox::DiskGuard>,
) {
  let wall = Duration::from_secs(limits.wall_secs);
  let waiter_child = child;
  std::thread::spawn(move || {
    let started = Instant::now();
    let mut timed_out = false;
    let mut over_budget = false;
    let status = loop {
      let polled = {
        let mut slot = waiter_child.lock().unwrap_or_else(|e| e.into_inner());
        // Kill the process group before reaping the leader so a background process cannot outlive the session.
        slot.try_wait_and_kill_group()
      };
      match polled {
        Ok(Some(status)) => break Some(status),
        Ok(None) if started.elapsed() >= wall => {
          timed_out = true;
          signal_group_if_running(&mut waiter_child.lock().unwrap_or_else(|e| e.into_inner()), KILL);
        }
        // The run has produced more than the terminal can show: end it now, the same way on every OS, instead of
        // waiting for this platform's CPU or wall-clock limit to catch the runaway (16 s on Linux, up to 59 s on the
        // Mac) while the output is read and thrown away.
        Ok(None) if budget.exhausted() && !over_budget => {
          over_budget = true;
          signal_group_if_running(&mut waiter_child.lock().unwrap_or_else(|e| e.into_inner()), KILL);
        }
        Ok(None) => std::thread::sleep(crate::sandbox::process::poll_interval(started.elapsed())),
        Err(_) => break None,
      }
    };
    // A process the program left in the background holds the output pipes, and joining would wait for it: after a
    // short grace the group is ended, which closes them. (A leftover is a member of the group, so its id is still ours.)
    let grace = Instant::now() + Duration::from_secs(2);
    while !readers.iter().all(|r| r.is_finished()) && Instant::now() < grace {
      std::thread::sleep(Duration::from_millis(20));
    }
    if !readers.iter().all(|r| r.is_finished()) {
      #[cfg(unix)]
      kill_leftovers(&waiter_child.lock().unwrap_or_else(|e| e.into_inner()).child);
    }
    for r in readers {
      let _ = r.join();
    }
    SESSIONS.lock().unwrap_or_else(|e| e.into_inner()).remove(&run_id);
    // The session has ended: stop its cgroup scope promptly (CollectMode would also collect it once empty).
    #[cfg(target_os = "linux")]
    crate::sandbox::cgroup::stop_run(waiter_child.lock().unwrap_or_else(|e| e.into_inner()).child.id());
    // The run has ended and its scope is stopped: now that nothing of it is writing, reclaim its over-budget output.
    if let Some(guard) = &disk_guard {
      if let Some(reclaimed) = guard.reclaim() {
        let notice = reclaimed.notice(guard.budget_mb());
        captured[1].lock().unwrap_or_else(|e| e.into_inner()).push_str(&notice);
        emit(InteractiveEvent::Output { stream: "stderr".into(), text: notice, run_id: Some(run_id.clone()) });
      }
    }
    let code = status.and_then(|s| s.code()).unwrap_or(-1);
    let mut stderr = captured[1].lock().unwrap_or_else(|e| e.into_inner()).clone();
    // Output past the run's budget was read and dropped: say so once, in the terminal and in the captured stderr.
    let dropped = budget.dropped();
    if dropped > 0 {
      let notice = output_flow::truncation_notice(dropped);
      stderr.push_str(&notice);
      emit(InteractiveEvent::Output { stream: "stderr".into(), text: notice, run_id: Some(run_id.clone()) });
    }
    if timed_out {
      stderr.push_str(&format!("\nStopped: the program ran past its {} second limit.\n", wall.as_secs()));
    }
    if over_budget {
      let notice = "\nStopped: the program produced more output than the terminal can show.\n";
      stderr.push_str(notice);
      emit(InteractiveEvent::Output { stream: "stderr".into(), text: notice.into(), run_id: Some(run_id.clone()) });
    }
    emit(InteractiveEvent::Exit {
      success: status.map(|s| s.success()).unwrap_or(false) && !timed_out && !over_budget,
      code,
      stdout: captured[0].lock().unwrap_or_else(|e| e.into_inner()).clone(),
      stderr,
      timed_out,
      run_id: Some(run_id),
    });
  });
}

/// Start `cmd` as an interactive session keyed by "default".
pub fn start(
  cmd: std::process::Command,
  limits: &crate::sandbox::ResourceLimits,
  emit: Arc<dyn Fn(InteractiveEvent) + Send + Sync>,
) -> Result<(), String> {
  start_with_id("default", cmd, limits, emit)
}

/// Start `cmd` as an interactive session keyed by `run_id`, with no disk guard (what tests and non-learner callers use).
pub fn start_with_id(
  run_id: &str,
  cmd: std::process::Command,
  limits: &crate::sandbox::ResourceLimits,
  emit: Arc<dyn Fn(InteractiveEvent) + Send + Sync>,
) -> Result<(), String> {
  start_with_id_guarded(run_id, cmd, limits, emit, None)
}

/// Start `cmd` as an interactive session keyed by `run_id`. `limits` are applied as rlimits (Unix) and its `wall_secs`
/// as the session's wall clock. `emit` receives every output chunk and, last, the exit. `disk_guard`, when given,
/// reclaims the run's over-budget output when it ends (item 4).
pub fn start_with_id_guarded(
  run_id: &str,
  mut cmd: std::process::Command,
  limits: &crate::sandbox::ResourceLimits,
  emit: Arc<dyn Fn(InteractiveEvent) + Send + Sync>,
  disk_guard: Option<crate::sandbox::DiskGuard>,
) -> Result<(), String> {
  let mut sessions = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
  if sessions.contains_key(run_id) {
    return Err("a program is already running; stop it first (Ctrl+C)".into());
  }
  if sessions.len() >= MAX_SESSIONS {
    return Err(format!("{MAX_SESSIONS} programs are already running; stop one first (Ctrl+C)"));
  }
  crate::sandbox::apply_unix_rlimits(&mut cmd, limits);
  #[cfg(unix)]
  {
    use std::os::unix::process::CommandExt;
    cmd.process_group(0);
    // Ctrl+C is SIGINT, so the program must hear it. A process started in the background of a non-interactive
    // shell (a launcher, `nohup app &`) begins with SIGINT ignored, and children inherit that across exec:
    // Python then never raised KeyboardInterrupt and was killed after the grace period. Restore the default.
    // SAFETY: runs in the child between fork and exec. signal() is async-signal-safe, and the closure captures and
    // allocates nothing. Resetting a disposition to SIG_DFL installs no handler, so no Rust code runs in signal context.
    unsafe {
      cmd.pre_exec(|| {
        libc::signal(libc::SIGINT, libc::SIG_DFL);
        Ok(())
      });
    }
  }
  cmd
    .stdin(std::process::Stdio::piped())
    .stdout(std::process::Stdio::piped())
    .stderr(std::process::Stdio::piped());
  // On Linux, spawn INTO the run's aggregate cgroup scope (moved and confirmed before exec); elsewhere a plain spawn,
  // with Windows joining the app's kill-on-close job.
  #[cfg(target_os = "linux")]
  let mut child = crate::sandbox::cgroup::spawn_confined(cmd, limits).map_err(|e| format!("Failed to spawn process: {e}"))?;
  #[cfg(not(target_os = "linux"))]
  let mut child = {
    let child = cmd.spawn().map_err(|e| format!("Failed to spawn process: {e}"))?;
    #[cfg(windows)]
    crate::sandbox::lifetime::bind_child_after_spawn(child.id());
    child
  };
  let stdin = child.stdin.take();
  let streams = [("stdout", child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>)), (
    "stderr",
    child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>),
  )];
  let child = Arc::new(Mutex::new(TrackedChild::new(child)));
  let captured: [Arc<Mutex<String>>; 2] = [Arc::new(Mutex::new(String::new())), Arc::new(Mutex::new(String::new()))];

  let budget = Arc::new(output_flow::RunBudget::new(output_flow::RUN_BUDGET));
  let readers = spawn_readers(Some(run_id.to_string()), streams, &captured, &budget, emit.clone());
  spawn_waiter(run_id.to_string(), child.clone(), limits, readers, captured, budget, emit, disk_guard);

  sessions.insert(run_id.to_string(), Session { child, stdin: stdin.map(|s| Arc::new(Mutex::new(s))) });
  Ok(())
}

/// Send one line of input (a newline is appended) to the default session, or the only running session.
pub fn send_line(line: &str) -> Result<(), String> {
  send_line_id(None, line)
}

/// Send one line of input (a newline is appended) to the session identified by `run_id`.
pub fn send_line_id(run_id: Option<&str>, line: &str) -> Result<(), String> {
  send_text_id(run_id, line, true)
}

/// Send typed text to the session identified by `run_id`, with the newline Enter adds or without it. Ctrl+D after
/// typed text sends the text as it is, as a terminal does: the program reads what was typed, a line that has not
/// ended, and only a Ctrl+D on an empty line is end-of-file.
pub fn send_text_id(run_id: Option<&str>, text: &str, newline: bool) -> Result<(), String> {
  let stdin = {
    let mut sessions = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
    let session = pick(&mut sessions, run_id)?;
    session.stdin.clone().ok_or("input is already closed (Ctrl+D)")?
  };
  let mut stdin = stdin.lock().unwrap_or_else(|e| e.into_inner());
  let bytes = if newline { format!("{text}\n") } else { text.to_string() };
  stdin.write_all(bytes.as_bytes()).map_err(|e| e.to_string())?;
  stdin.flush().map_err(|e| e.to_string())
}

/// End input (Ctrl+D): the program reads end-of-file.
pub fn close_input() -> Result<(), String> {
  close_input_id(None)
}

/// End input (Ctrl+D) for the session identified by `run_id`.
pub fn close_input_id(run_id: Option<&str>) -> Result<(), String> {
  let mut sessions = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
  let session = pick(&mut sessions, run_id)?;
  session.stdin = None;
  Ok(())
}

/// At quit: kill every session's whole process group at once, with no interrupt grace (the app is going). Returns how
/// many sessions were running. Each waiter then reports and removes its session as usual.
pub fn kill_all_for_exit() -> usize {
  let sessions = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
  for session in sessions.values() {
    signal_group_if_running(&mut session.child.lock().unwrap_or_else(|e| e.into_inner()), KILL);
  }
  sessions.len()
}

/// How long a program interrupted with Ctrl+C has to finish its clean-up before it is killed.
const INTERRUPT_GRACE: Duration = crate::sandbox::process::INTERRUPT_GRACE;

/// Stop the program (Ctrl+C), as a terminal does: SIGINT to its whole process group, so a Python program gets
/// KeyboardInterrupt and runs its `finally` (a server closes its socket), and cargo and the program both hear
/// it. A program still running after INTERRUPT_GRACE is killed, so one that ignores the interrupt still stops.
/// The exit is reported through the waiter either way.
pub fn stop() -> Result<(), String> {
  stop_id(None)
}

/// Stop the program identified by `run_id` (Ctrl+C), as a terminal does: SIGINT to its whole process group.
pub fn stop_id(run_id: Option<&str>) -> Result<(), String> {
  // A batch run (the tab's tests or checks) has no session; it is stopped by the same id.
  if run_id.is_some_and(crate::sandbox::stop_batch) {
    return Ok(());
  }
  let mut sessions = SESSIONS.lock().unwrap_or_else(|e| e.into_inner());
  let session = pick(&mut sessions, run_id)?;
  #[cfg(unix)]
  {
    let child = session.child.clone();
    signal_group_if_running(&mut child.lock().unwrap_or_else(|e| e.into_inner()), libc::SIGINT);
    std::thread::spawn(move || {
      std::thread::sleep(INTERRUPT_GRACE);
      signal_group_if_running(&mut child.lock().unwrap_or_else(|e| e.into_inner()), KILL);
    });
  }
  #[cfg(not(unix))]
  signal_group_if_running(&mut session.child.lock().unwrap_or_else(|e| e.into_inner()), KILL);
  Ok(())
}

#[cfg(unix)]
const KILL: i32 = libc::SIGKILL;
#[cfg(not(unix))]
const KILL: i32 = 9;

/// Signal the program's whole process group while the leader is still running.
///
/// If the leader has already exited, `try_wait_and_kill_group` kills its group before reaping it.
fn signal_group_if_running(slot: &mut TrackedChild, signal: i32) {
  if slot.reaped {
    return;
  }
  if !matches!(slot.try_wait_and_kill_group(), Ok(None)) {
    return;
  }
  #[cfg(unix)]
  // SAFETY: kill takes integers and touches no memory of ours. The leader is still running, so the group id is ours.
  unsafe {
    libc::kill(-(slot.child.id() as i32), signal);
  }
  if signal == KILL {
    let _ = slot.child.kill();
  }
}

/// After the program exited: end what it left running in its group (a background process holding the pipes). Only
/// called while a reader is still open, which means some process still holds the pipe; when that is a member of the
/// group the group id is still in use and cannot be anyone else's.
#[cfg(unix)]
fn kill_leftovers(child: &Child) {
  // SAFETY: as in signal_group_if_running: integers only, and the group is still ours while a member holds the pipe.
  unsafe {
    libc::kill(-(child.id() as i32), libc::SIGKILL);
  }
}

#[cfg(all(test, unix))]
mod tests {
  use super::*;
  use std::sync::mpsc;

  fn session(script: &str, limits: crate::sandbox::ResourceLimits) -> mpsc::Receiver<InteractiveEvent> {
    let (tx, rx) = mpsc::channel();
    let tx = Mutex::new(tx);
    let emit: Arc<dyn Fn(InteractiveEvent) + Send + Sync> = Arc::new(move |e| {
      let _ = tx.lock().unwrap().send(e);
    });
    let mut cmd = std::process::Command::new("/bin/sh");
    cmd.args(["-c", script]);
    start(cmd, &limits, emit).unwrap();
    rx
  }

  fn exit_of(rx: &mpsc::Receiver<InteractiveEvent>) -> InteractiveEvent {
    loop {
      match rx.recv_timeout(Duration::from_secs(20)).expect("session should end") {
        e @ InteractiveEvent::Exit { .. } => return e,
        _ => continue,
      }
    }
  }

  /// A program that ends leaving a process in the background still ends its session: the leftover held the output
  /// pipes, so the session used to stay "running" until it exited.
  #[test]
  fn a_program_that_leaves_a_background_process_still_ends() {
    let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let started = Instant::now();
    let rx = session("sleep 30 & echo started", crate::sandbox::ResourceLimits { wall_secs: 60, ..Default::default() });
    match exit_of(&rx) {
      InteractiveEvent::Exit { stdout, .. } => assert!(stdout.contains("started"), "{stdout}"),
      _ => unreachable!(),
    }
    assert!(started.elapsed() < Duration::from_secs(8), "{:?}", started.elapsed());
    assert!(!is_running());
  }

  // One test drives every case in sequence, because there is one session slot by design.
  #[test]
  fn a_session_takes_typed_input_ends_on_eof_and_can_be_stopped() {
    let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let generous = crate::sandbox::ResourceLimits { wall_secs: 60, ..Default::default() };

    // Typed input reaches the program, line by line.
    let rx = session("read a; read b; echo \"guess $a then $b\"", generous);
    while !is_running() {}
    send_line("50").unwrap();
    send_line("75").unwrap();
    match exit_of(&rx) {
      InteractiveEvent::Exit { success, stdout, .. } => {
        assert!(success);
        assert!(stdout.contains("guess 50 then 75"), "{stdout}");
      }
      _ => unreachable!(),
    }

    // A second start while one runs is refused; Ctrl+D gives the program end-of-file.
    let rx = session("cat; echo done", generous);
    while !is_running() {}
    let mut cmd = std::process::Command::new("/bin/true");
    cmd.arg("x");
    let noop: Arc<dyn Fn(InteractiveEvent) + Send + Sync> = Arc::new(|_| {});
    assert!(start(cmd, &generous, noop).is_err());
    send_line("hello").unwrap();
    close_input().unwrap();
    match exit_of(&rx) {
      InteractiveEvent::Exit { stdout, .. } => assert!(stdout.contains("hello") && stdout.contains("done")),
      _ => unreachable!(),
    }

    // Ctrl+D after typed text sends the text with no newline: the program reads it as the end of its last line.
    let rx = session("cat; echo done", generous);
    while !is_running() {}
    send_text_id(None, "tail", false).unwrap();
    close_input().unwrap();
    match exit_of(&rx) {
      InteractiveEvent::Exit { stdout, .. } => assert!(stdout.contains("taildone"), "{stdout}"),
      _ => unreachable!(),
    }

    // Ctrl+C stops a program that would wait forever.
    let rx = session("sleep 1000", generous);
    while !is_running() {}
    stop().unwrap();
    match exit_of(&rx) {
      InteractiveEvent::Exit { success, .. } => assert!(!success),
      _ => unreachable!(),
    }

    // Ctrl+C is an interrupt first: a program that handles it gets to clean up (a Python server's `finally`),
    // even when this process itself was started with SIGINT ignored, as a background launcher leaves it.
    // SAFETY: test only. Setting SIG_IGN installs no handler; the disposition is restored below. It is process-wide, so
    // this test is the only one in the binary that touches SIGINT.
    let previous = unsafe { libc::signal(libc::SIGINT, libc::SIG_IGN) };
    let rx = session("trap 'echo cleaned up; exit 3' INT; while :; do sleep 0.1; done", generous);
    while !is_running() {}
    std::thread::sleep(Duration::from_millis(200));
    stop().unwrap();
    match exit_of(&rx) {
      InteractiveEvent::Exit { code, stdout, .. } => {
        assert!(stdout.contains("cleaned up"), "the handler ran: {stdout}");
        assert_eq!(code, 3);
      }
      _ => unreachable!(),
    }

    // SAFETY: restores the disposition saved above (a value signal() itself returned).
    unsafe {
      libc::signal(libc::SIGINT, previous);
    }

    // A program that ignores the interrupt is still stopped, after the grace period.
    let rx = session("trap '' INT; while :; do sleep 0.1; done", generous);
    while !is_running() {}
    std::thread::sleep(Duration::from_millis(200));
    stop().unwrap();
    match exit_of(&rx) {
      InteractiveEvent::Exit { success, .. } => assert!(!success),
      _ => unreachable!(),
    }

    // The wall clock still applies, and says so.
    let short = crate::sandbox::ResourceLimits { wall_secs: 1, ..Default::default() };
    let rx = session("sleep 1000", short);
    match exit_of(&rx) {
      InteractiveEvent::Exit { timed_out, stderr, .. } => {
        assert!(timed_out);
        assert!(stderr.contains("1 second limit"), "{stderr}");
      }
      _ => unreachable!(),
    }
    assert!(!is_running());
  }

  /// `while True: print(...)` through the real reader, flusher and waiter: the terminal hears a bounded number of events
  /// and a bounded number of bytes, hears once how much was left out, and — the item-6 fix — the run ENDS as soon as the
  /// output budget is spent, well before its wall clock, with a plain message, the same on every OS. A generous wall
  /// clock proves the end came from the budget, not the clock.
  #[test]
  fn a_flooding_program_is_ended_promptly_when_it_floods_the_terminal() {
    let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let limits = crate::sandbox::ResourceLimits { wall_secs: 120, ..Default::default() };
    let rx = session("yes 'a line of output that a beginner printed in a loop'", limits);
    let started = Instant::now();
    let (mut events, mut bytes, mut notices) = (0usize, 0usize, 0usize);
    let exit = loop {
      match rx.recv_timeout(Duration::from_secs(30)).expect("the flood ends") {
        InteractiveEvent::Output { text, .. } => {
          events += 1;
          bytes += text.len();
          if text.contains("output truncated") {
            notices += 1;
          }
        }
        e @ InteractiveEvent::Exit { .. } => break e,
      }
    };
    // The end is prompt: it comes from the spent budget, not the 120 s wall clock.
    assert!(started.elapsed() < Duration::from_secs(20), "the run must end on the budget, not the wall: {:?}", started.elapsed());
    assert_eq!(notices, 1, "one notice");
    assert!(bytes <= output_flow::RUN_BUDGET + 200, "{bytes} bytes reached the terminal");
    assert!(events <= output_flow::RUN_BUDGET / output_flow::BATCH_MAX * 2 + 8 + 20, "{events} events");
    match exit {
      InteractiveEvent::Exit { stdout, stderr, timed_out, success, .. } => {
        assert!(!timed_out, "it ended on the output budget, not the wall clock");
        assert!(!success, "a flooded run is not a success");
        assert!(stdout.len() <= CAPTURE_CAP + 8, "captured {}", stdout.len());
        assert!(stderr.contains("bytes not shown"), "{stderr}");
        assert!(stderr.contains("more output than the terminal can show"), "the end message is present: {stderr}");
      }
      _ => unreachable!(),
    }
    assert!(!is_running());
  }

  /// A program that prints a prompt and then waits for input is heard at once, not after a window.
  #[test]
  fn a_prompt_before_a_wait_is_heard_promptly() {
    let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let generous = crate::sandbox::ResourceLimits { wall_secs: 60, ..Default::default() };
    let rx = session("printf 'Your guess: '; read a; echo \"got $a\"", generous);
    let started = Instant::now();
    match rx.recv_timeout(Duration::from_secs(5)).expect("the prompt arrives while the program waits") {
      InteractiveEvent::Output { text, .. } => assert_eq!(text, "Your guess: "),
      other => panic!("{other:?}"),
    }
    assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
    send_line("7").unwrap();
    match exit_of(&rx) {
      InteractiveEvent::Exit { stdout, .. } => assert!(stdout.contains("got 7"), "{stdout}"),
      _ => unreachable!(),
    }
  }

  #[test]
  fn no_more_than_max_sessions_run_at_once() {
    let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let generous = crate::sandbox::ResourceLimits { wall_secs: 60, ..Default::default() };
    let quiet: Arc<dyn Fn(InteractiveEvent) + Send + Sync> = Arc::new(|_| {});
    let sleeper = || {
      let mut cmd = std::process::Command::new("/bin/sh");
      cmd.args(["-c", "read a"]);
      cmd
    };
    for i in 0..MAX_SESSIONS {
      start_with_id(&format!("tab-{i}"), sleeper(), &generous, quiet.clone()).unwrap();
    }
    let refused = start_with_id("tab-extra", sleeper(), &generous, quiet.clone());
    for i in 0..MAX_SESSIONS {
      let _ = close_input_id(Some(&format!("tab-{i}")));
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    while is_running() && Instant::now() < deadline {
      std::thread::sleep(Duration::from_millis(50));
    }
    assert!(refused.unwrap_err().contains("already running"));
    assert!(!is_running());
  }

  #[test]
  fn two_sessions_can_run_simultaneously_keyed_by_run_id() {
    let _serial = TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
    let generous = crate::sandbox::ResourceLimits { wall_secs: 60, ..Default::default() };

    let (tx1, rx1) = mpsc::channel();
    let tx1 = Mutex::new(tx1);
    let emit1: Arc<dyn Fn(InteractiveEvent) + Send + Sync> = Arc::new(move |e| {
      let _ = tx1.lock().unwrap().send(e);
    });
    let mut cmd1 = std::process::Command::new("/bin/sh");
    cmd1.args(["-c", "read a; echo \"s1: $a\""]);
    start_with_id("term-1", cmd1, &generous, emit1).unwrap();

    let (tx2, rx2) = mpsc::channel();
    let tx2 = Mutex::new(tx2);
    let emit2: Arc<dyn Fn(InteractiveEvent) + Send + Sync> = Arc::new(move |e| {
      let _ = tx2.lock().unwrap().send(e);
    });
    let mut cmd2 = std::process::Command::new("/bin/sh");
    cmd2.args(["-c", "read b; echo \"s2: $b\""]);
    start_with_id("term-2", cmd2, &generous, emit2).unwrap();

    assert!(is_running_id("term-1"));
    assert!(is_running_id("term-2"));

    send_line_id(Some("term-1"), "hello_from_1").unwrap();
    match exit_of(&rx1) {
      InteractiveEvent::Exit { success, stdout, run_id, .. } => {
        assert!(success);
        assert!(stdout.contains("s1: hello_from_1"), "{stdout}");
        assert_eq!(run_id.as_deref(), Some("term-1"));
      }
      _ => unreachable!(),
    }

    // Session 1 ended, but session 2 is still running.
    assert!(!is_running_id("term-1"));
    assert!(is_running_id("term-2"));

    send_line_id(Some("term-2"), "hello_from_2").unwrap();
    match exit_of(&rx2) {
      InteractiveEvent::Exit { success, stdout, run_id, .. } => {
        assert!(success);
        assert!(stdout.contains("s2: hello_from_2"), "{stdout}");
        assert_eq!(run_id.as_deref(), Some("term-2"));
      }
      _ => unreachable!(),
    }

    assert!(!is_running());
  }
}
