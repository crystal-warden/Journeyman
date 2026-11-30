//! Tests for `interactive.rs`.

use super::*;
use crate::test_support::*;
use crate::toolchain;
use crate::PreparedRun;

#[test]
fn the_guessing_game_takes_a_guess_in_the_sandbox() {
  // N11 against the real toolchain: `cargo run` compiled by the prepare step, then the program runs
  // in the sandbox with stdin open, reads a typed line, and answers, as the book's chapter 2 asks.
  let _serial = interactive::TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
  let (base, triple) = (std::path::Path::new(env!("CARGO_MANIFEST_DIR")), toolchain::get_target_triple());
  let root = toolchain::resolve_toolchain_in_roots(&[base.join("toolchains/rust-book").join(triple)], "cargo").1.unwrap_or_default();
  let manifest = base.join("../public/packs/rust-book/manifest.json");
  if !root.join("bin/cargo").exists() || !manifest.exists() { return; }
  let spec: toolchain::Toolchain = serde_json::from_value(serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(&manifest).unwrap()).unwrap()["toolchain"].clone()).unwrap();
  let ws = unique_dir("guessing_game");
  write_company_repo(&ws);
  std::fs::write(ws.join("receive/src/main.rs"), "use std::io;\nfn main() {\n    println!(\"Please input your guess.\");\n    let mut guess = String::new();\n    io::stdin().read_line(&mut guess).expect(\"read\");\n    let n: u32 = guess.trim().parse().expect(\"number\");\n    println!(\"You guessed: {n}\");\n}\n").unwrap();
  let cargo = root.join("bin/cargo");
  let (argv, mut limits) = match prepare_toolchain_run(&ws, &cargo, Some(root.clone()), &spec, "run", None, None, None).unwrap() {
    PreparedRun::Ready { argv, limits, .. } => (argv, limits),
    PreparedRun::Failed(out) => panic!("compile failed: {}", out.stderr),
  };
  limits.wall_secs = 60;
  let cmd = toolchain_sandbox_invocation_with(&ws, &cargo, Some(&root), &spec, &argv, &limits, None);
  let (tx, rx) = std::sync::mpsc::channel();
  let tx = std::sync::Mutex::new(tx);
  interactive::start(cmd, &limits, std::sync::Arc::new(move |e| { let _ = tx.lock().unwrap().send(e); })).unwrap();
  // Wait for the prompt, then type a guess, as a learner would.
  let mut seen = String::new();
  while !seen.contains("Please input your guess.") {
    if let Ok(interactive::InteractiveEvent::Output { text, .. }) = rx.recv_timeout(std::time::Duration::from_secs(60)) { seen.push_str(&text); }
  }
  interactive::send_line("42").unwrap();
  let exit = loop {
    match rx.recv_timeout(std::time::Duration::from_secs(60)).expect("program should finish") {
      e @ interactive::InteractiveEvent::Exit { .. } => break e,
      _ => continue,
    }
  };
  if let interactive::InteractiveEvent::Exit { success, stdout, stderr, .. } = exit {
    assert!(success, "{stderr}");
    assert!(stdout.contains("You guessed: 42"), "{stdout}");
  }
  let _ = std::fs::remove_dir_all(&ws);
}

// ---------------------------------------------------------------------------------------------- the final summary

/// Start `script` (a /bin/sh program) as a session and collect its events up to and including the exit.
#[cfg(unix)]
fn run_to_exit(run_id: &str, script: &str) -> Vec<interactive::InteractiveEvent> {
  let (tx, rx) = std::sync::mpsc::channel();
  let tx = std::sync::Mutex::new(tx);
  let mut cmd = std::process::Command::new("/bin/sh");
  cmd.args(["-c", script]);
  let limits = crate::sandbox::ResourceLimits { wall_secs: 30, ..Default::default() };
  interactive::start_with_id(run_id, cmd, &limits, std::sync::Arc::new(move |e| { let _ = tx.lock().unwrap().send(e); })).unwrap();
  let mut events = Vec::new();
  loop {
    let e = rx.recv_timeout(std::time::Duration::from_secs(20)).expect("the run ends");
    let done = matches!(e, interactive::InteractiveEvent::Exit { .. });
    events.push(e);
    if done {
      return events;
    }
  }
}

/// The test summary is the last thing `python -m unittest` writes, on stderr, immediately before it exits. A learner must
/// always see it in the terminal, and the lesson flow, which reads the exit event's captured text, must always get it:
/// every output event is delivered BEFORE the exit event (the exit waits for both streams' last batch), and the exit
/// carries the whole summary. Many runs in a loop, since a lost last batch is a race, with output of every shape: the
/// summary alone, after a long stream that fills several batches, with no final newline, and on both streams.
#[cfg(unix)]
#[test]
fn a_summary_printed_just_before_exit_is_always_delivered_before_the_exit_event() {
  let _serial = interactive::TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
  let summary = "----------------------------------------------------------------------\nRan 4 tests in 0.001s\n\nOK";
  let shapes = [
    // the summary alone, as a quick test run prints it
    format!("printf '%s\\n' '{}' >&2", summary.replace('\n', "' '")),
    // after a long stream (several batches), the summary written the instant before exit
    format!("i=0; while [ $i -lt 4000 ]; do echo \"test_$i ... ok\" >&2; i=$((i+1)); done; printf '%s\\n' '{}' >&2", summary.replace('\n', "' '")),
    // no final newline, and a line on stdout at the end too
    "echo done; printf '%s' 'Ran 4 tests OK' >&2".to_string(),
  ];
  for (shape_no, script) in shapes.iter().enumerate() {
    for i in 0..40 {
      let events = run_to_exit(&format!("summary-{shape_no}-{i}"), script);
      let exit_at = events.len() - 1;
      let mut shown = String::new();
      for (n, e) in events.iter().enumerate() {
        if let interactive::InteractiveEvent::Output { stream, text, .. } = e {
          assert!(n < exit_at, "output after the exit event");
          if stream == "stderr" {
            shown.push_str(text);
          }
        }
      }
      let interactive::InteractiveEvent::Exit { success, stderr, .. } = &events[exit_at] else { unreachable!() };
      assert!(*success, "shape {shape_no} run {i} failed");
      let tail = if shape_no == 2 { "Ran 4 tests OK" } else { "Ran 4 tests in 0.001s" };
      assert!(shown.contains(tail), "shape {shape_no} run {i}: the terminal never showed the summary; it showed {} bytes", shown.len());
      assert!(stderr.contains(tail), "shape {shape_no} run {i}: the exit event does not carry the summary");
      assert_eq!(shown.trim_end(), stderr.trim_end(), "shape {shape_no} run {i}: what the terminal showed is what the exit event carries");
    }
  }
}

/// The batch path (`run_toolchain`, which `python -m unittest` takes) returns the whole output with the run's end, so
/// nothing can arrive after it; this keeps that true under the sandbox the app uses, run after run.
#[cfg(target_os = "linux")]
#[test]
fn a_batch_run_returns_its_final_summary_every_time() {
  let ws = unique_dir("batch_summary");
  let limits = crate::sandbox::ResourceLimits { wall_secs: 20, ..Default::default() };
  for i in 0..40 {
    let script = "echo setup; printf '%s\\n' 'Ran 4 tests in 0.001s' '' 'OK' >&2";
    let cmd = crate::sandbox::wrap_sandboxed_command_in(std::path::Path::new("/bin/sh"), &["-c".into(), script.into()], &ws, &[], &[], &limits, false, None);
    let out = crate::sandbox::run_sandboxed_command_with(cmd, &limits, 50 * 1024).unwrap();
    assert!(out.success && out.stderr.contains("Ran 4 tests in 0.001s") && out.stderr.trim_end().ends_with("OK"), "run {i}: {:?}", out.stderr);
  }
  let _ = std::fs::remove_dir_all(&ws);
}

/// The per-run cgroup scope adds the time the move takes before the run executes, never a place for output to be lost:
/// a run that prints its summary and exits at once, started through the scope, delivers all of it.
#[cfg(target_os = "linux")]
#[test]
fn a_run_started_through_a_scope_delivers_its_final_summary() {
  use std::io::Read;
  let limits = crate::sandbox::ResourceLimits::default();
  for i in 0..8 {
    let mut cmd = std::process::Command::new("/bin/sh");
    cmd.args(["-c", "printf '%s\\n' 'Ran 4 tests in 0.001s' 'OK' >&2"]).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
    let (mut child, _mechanism, unit) = crate::sandbox::cgroup::spawn_confined_forced(cmd, &limits).unwrap();
    let mut err = String::new();
    child.stderr.take().unwrap().read_to_string(&mut err).unwrap();
    let _ = child.wait();
    if unit.is_some() {
      crate::sandbox::cgroup::stop_run(child.id());
    }
    assert!(err.contains("Ran 4 tests in 0.001s") && err.trim_end().ends_with("OK"), "run {i}: {err:?}");
  }
}
