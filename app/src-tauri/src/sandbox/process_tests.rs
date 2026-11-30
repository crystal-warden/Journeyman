//! Tests for `sandbox_process.rs`.

use super::*;
use crate::test_support::*;

#[test]
fn test_sandboxed_timeout_infinite_loop() {
  // Spawns a runaway infinite loop process and asserts it is terminated within timeout
  let mut cmd = std::process::Command::new(host_python());
  cmd.arg("-c").arg("import time\nwhile True:\n    time.sleep(0.1)");

  let short_timeout = std::time::Duration::from_secs(2);
  let res = run_sandboxed_command(cmd, short_timeout, 51200).unwrap();

  assert!(!res.success);
  assert_eq!(res.code, -1);
  assert!(res.stderr.contains("timed out"));
}

#[test]
fn test_sandboxed_output_truncation() {
  let mut cmd = std::process::Command::new(host_python());
  cmd.arg("-c").arg("import sys; sys.stdout.write('A' * 100000); sys.stdout.flush()");

  let timeout = std::time::Duration::from_secs(5);
  let res = run_sandboxed_command(cmd, timeout, 1024).unwrap();

  eprintln!("DEBUG RES STDOUT LEN: {}", res.stdout.len());
  eprintln!("DEBUG RES STDERR: {}", res.stderr);

  assert!(res.stdout.contains("[Output truncated: exceeded 1KB limit]"));
  assert!(res.stdout.len() < 2000);
}

/// A timeout ends what the command started too: killing only the direct child left a grandchild holding the output
/// pipes, and the command returned only when the grandchild did (measured 20.8 s for a 1 s limit, 2026-10-20).
#[cfg(unix)]
#[test]
fn a_timeout_ends_the_commands_children_too() {
  let mut cmd = std::process::Command::new("sh");
  cmd.arg("-c").arg("sleep 30 & wait");
  let started = std::time::Instant::now();
  let res = run_sandboxed_command(cmd, std::time::Duration::from_secs(1), 1024).unwrap();
  assert!(res.stderr.contains("timed out"));
  assert!(started.elapsed() < std::time::Duration::from_secs(6), "{:?}", started.elapsed());
}

/// A command that ends leaving a process in the background still returns: after a short grace the leftover is ended.
#[cfg(unix)]
#[test]
fn a_command_that_leaves_a_background_process_still_returns() {
  let mut cmd = std::process::Command::new("sh");
  cmd.arg("-c").arg("sleep 30 & echo done");
  let started = std::time::Instant::now();
  let res = run_sandboxed_command(cmd, std::time::Duration::from_secs(20), 1024).unwrap();
  assert!(res.success);
  assert!(res.stdout.contains("done"));
  assert!(started.elapsed() < std::time::Duration::from_secs(6), "{:?}", started.elapsed());
}

#[test]
#[cfg(target_os = "linux")]
fn a_background_command_runs_niced_inside_the_sandbox() {
  // Through the sandbox wrapper the app uses (Landlock and seccomp here, or bwrap), so the priority is shown to
  // survive both the wrapper and the syscall filter, not only a bare spawn.
  let ws = std::env::temp_dir().join(format!("jm_background_priority_{}", std::process::id()));
  std::fs::create_dir_all(&ws).unwrap();
  let run = |background: bool| {
    let mut cmd = wrap_with_bwrap(std::path::Path::new("/bin/sh"), &["-c".into(), "nice".into()], &ws, &[], &[], &ResourceLimits::default());
    if background {
      run_at_background_priority(&mut cmd);
    }
    let out = run_sandboxed_command_with(cmd, &ResourceLimits::default(), 51200).unwrap();
    assert!(out.success, "stderr: {}", out.stderr);
    out.stdout.trim().parse::<i32>().expect("nice prints the niceness")
  };
  let normal = run(false);
  let background = run(true);
  let _ = std::fs::remove_dir_all(&ws);
  assert_eq!(background, normal.max(BACKGROUND_NICE), "normal {normal}, background {background}");
}

#[test]
#[cfg(target_os = "linux")]
fn a_background_command_reads_and_writes_in_the_idle_disk_class() {
  let mut cmd = std::process::Command::new("/bin/sleep");
  cmd.arg("2");
  run_at_background_priority(&mut cmd);
  let mut child = cmd.spawn().unwrap();
  // SAFETY: plain system calls on a child of ours that is still running (sleep 2), so its pid is not reused.
  let (ioprio, nice) = unsafe {
    let ioprio = libc::syscall(libc::SYS_ioprio_get, 1 as libc::c_long, child.id() as libc::c_long);
    *libc::__errno_location() = 0;
    let nice = libc::getpriority(libc::PRIO_PROCESS as _, child.id());
    (ioprio, nice)
  };
  let _ = child.kill();
  let _ = child.wait();
  assert_eq!(ioprio >> 13, 3, "IOPRIO_CLASS_IDLE, got {ioprio}");
  assert!(nice >= BACKGROUND_NICE, "nice {nice}");
}

#[test]
#[cfg(target_os = "macos")]
fn a_background_command_runs_niced() {
  let mut cmd = std::process::Command::new("/bin/sh");
  cmd.args(["-c", "ps -o nice= -p $$"]);
  run_at_background_priority(&mut cmd);
  let out = cmd.output().unwrap();
  let nice: i32 = String::from_utf8_lossy(&out.stdout).trim().parse().unwrap();
  assert!(nice >= BACKGROUND_NICE, "nice {nice}");
}

#[test]
fn a_running_command_is_looked_at_often_while_young_and_every_fifty_milliseconds_once_old() {
  use std::time::Duration;
  let ms = |n: u64| Duration::from_millis(n);
  assert_eq!(super::process::poll_interval(ms(0)), ms(2));
  assert_eq!(super::process::poll_interval(ms(100)), ms(10));
  assert_eq!(super::process::poll_interval(ms(300)), ms(30));
  assert_eq!(super::process::poll_interval(ms(5_000)), ms(50));
  assert_eq!(super::process::poll_interval(Duration::from_secs(900)), ms(50));
}
