//! Tests for `trial.rs`, with a fake model server: this test binary itself, started again to run only
//! `fake_llama_server`, which serves `/health` and a streamed answer the way llama-server does, in a mode the test
//! picks. Being a real process, it shows that the runner kills and reaps what it started.

use super::trial::*;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

const MODE: &str = "JOURNEYMAN_FAKE_TRIAL_SERVER";
const PORT: &str = "JOURNEYMAN_FAKE_TRIAL_PORT";

/// The fake server. In a normal test run it has no mode and returns at once; started by `fake(..)` it serves until it
/// is killed.
#[test]
fn fake_llama_server() {
  let Ok(mode) = std::env::var(MODE) else { return };
  let port: u16 = std::env::var(PORT).unwrap().parse().unwrap();
  if mode == "exits" {
    std::process::exit(3);
  }
  let listener = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
  let started = Instant::now();
  for stream in listener.incoming() {
    let Ok(mut stream) = stream else { continue };
    let mode = mode.clone();
    std::thread::spawn(move || {
      let mut buf = vec![0u8; 8192];
      let mut got = Vec::new();
      // The request line and headers, then the body by its length.
      loop {
        let n = stream.read(&mut buf).unwrap_or(0);
        if n == 0 {
          return;
        }
        got.extend_from_slice(&buf[..n]);
        let text = String::from_utf8_lossy(&got).to_string();
        if let Some(end) = text.find("\r\n\r\n") {
          let len = text
            .lines()
            .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0)))
            .unwrap_or(0);
          if got.len() >= end + 4 + len {
            break;
          }
        }
      }
      let text = String::from_utf8_lossy(&got).to_string();
      if text.starts_with("GET /health") {
        let ready = match mode.as_str() {
          "never-ready" => false,
          "slow-load" => started.elapsed() > Duration::from_millis(600),
          _ => true,
        };
        let status = if ready { "200 OK" } else { "503 Service Unavailable" };
        let body = if ready { "{\"status\":\"ok\"}" } else { "{\"error\":\"loading\"}" };
        let _ = write!(stream, "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
        return;
      }
      let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n");
      if mode == "echo-bias" {
        // The answer is the watermark bias the question carried, so the test reads what was sent.
        let sent: serde_json::Value = text.split_once("\r\n\r\n").and_then(|(_, b)| serde_json::from_str(b).ok()).unwrap_or_default();
        let echo = sent.get("logit_bias").map(|b| b.to_string()).unwrap_or_else(|| "none".into());
        let chunk = serde_json::json!({ "choices": [{ "delta": { "content": echo }, "finish_reason": "stop" }] });
        let _ = write!(stream, "data: {chunk}\n\ndata: [DONE]\n\n");
        return;
      }
      let gap = if mode == "slow-answer" { Duration::from_millis(400) } else { Duration::from_millis(20) };
      let count = match mode.as_str() {
        "slow-answer" => 10_000,
        "chatty" => 500,
        _ => 12,
      };
      for i in 0..count {
        let chunk = serde_json::json!({ "choices": [{ "delta": { "content": format!("w{i} ") }, "finish_reason": null }] });
        if write!(stream, "data: {chunk}\n\n").is_err() {
          return;
        }
        let _ = stream.flush();
        std::thread::sleep(gap);
      }
      let last = serde_json::json!({ "choices": [{ "delta": {}, "finish_reason": "stop" }] });
      let _ = write!(stream, "data: {last}\n\ndata: [DONE]\n\n");
    });
  }
}

/// A spawn function that starts the fake server in `mode` on the runner's port.
fn fake(mode: &'static str) -> impl FnOnce(u16) -> std::io::Result<std::process::Child> {
  move |port| {
    std::process::Command::new(std::env::current_exe()?)
      .args(["--exact", "mentor::trial_tests::fake_llama_server", "--nocapture", "--test-threads", "1"])
      .env(MODE, mode)
      .env(PORT, port.to_string())
      .stdout(std::process::Stdio::null())
      .stderr(std::process::Stdio::null())
      .spawn()
  }
}

/// The process is gone (killed and reaped), not merely told to go.
fn gone(pid: Option<u32>) -> bool {
  let pid = pid.expect("the runner started a process");
  #[cfg(unix)]
  {
    // SAFETY: signal 0 delivers nothing; it only asks whether the pid names a process.
    unsafe { libc::kill(pid as libc::pid_t, 0) != 0 }
  }
  #[cfg(not(unix))]
  {
    let _ = pid;
    true // the runner's wait() returned, which is what reaping means there
  }
}

#[test]
fn a_test_measures_the_load_the_first_token_and_the_speed_and_stops_the_server() {
  let cancel = AtomicBool::new(false);
  let mut phases = Vec::new();
  let (outcome, pid) = run(fake("slow-load"), &cancel, Duration::from_secs(20), None, |p| phases.push((p.phase, p.tokens)));
  let Outcome::Finished(m) = outcome else { panic!("expected a finished test, got {outcome:?}") };
  assert_eq!(m.tokens, 12);
  assert!(m.answer.starts_with("w0 w1") && m.answer.ends_with("w11"), "{}", m.answer);
  assert!(m.load_ms >= 500, "the fake took 600 ms to load: {}", m.load_ms);
  assert!(m.tokens_per_second > 10.0, "one token every 20 ms: {}", m.tokens_per_second);
  assert_eq!(m.verdict, verdict(m.tokens_per_second));
  assert!(!m.capped);
  assert!(phases.iter().any(|(p, _)| *p == Phase::Loading), "progress says it is loading");
  assert_eq!(phases.last(), Some(&(Phase::Answering, 12)), "progress counts the tokens");
  assert!(gone(pid), "the server is stopped once the answer is in");
}

#[test]
fn a_server_that_never_gets_ready_is_stopped_at_the_time_limit() {
  let cancel = AtomicBool::new(false);
  let t = Instant::now();
  let (outcome, pid) = run(fake("never-ready"), &cancel, Duration::from_millis(1500), None, |_| {});
  assert_eq!(outcome, Outcome::TimedOut { phase: Phase::Loading, tokens: 0 });
  assert!(t.elapsed() < Duration::from_secs(5), "ended near the limit: {:?}", t.elapsed());
  assert!(gone(pid));
}

#[test]
fn a_slow_answer_is_stopped_at_the_time_limit_with_the_tokens_so_far() {
  let cancel = AtomicBool::new(false);
  let t = Instant::now();
  let (outcome, pid) = run(fake("slow-answer"), &cancel, Duration::from_millis(2000), None, |_| {});
  let Outcome::TimedOut { phase, tokens } = outcome else { panic!("expected a timeout, got {outcome:?}") };
  assert_eq!(phase, Phase::Answering);
  assert!(tokens >= 1, "some tokens arrived before the limit");
  assert!(t.elapsed() < Duration::from_secs(5), "a read in progress does not outlast the limit: {:?}", t.elapsed());
  assert!(gone(pid));
}

#[test]
fn cancel_stops_the_server_at_once_while_it_answers() {
  let cancel = AtomicBool::new(false);
  let t = Instant::now();
  let (outcome, pid) = std::thread::scope(|s| {
    s.spawn(|| {
      std::thread::sleep(Duration::from_millis(1200));
      cancel.store(true, Ordering::Release);
    });
    run(fake("slow-answer"), &cancel, Duration::from_secs(60), None, |_| {})
  });
  assert_eq!(outcome, Outcome::Cancelled);
  assert!(t.elapsed() < Duration::from_secs(4), "cancel did not wait for the limit: {:?}", t.elapsed());
  assert!(gone(pid), "cancel kills the server, which frees its memory");
}

#[test]
fn cancel_while_loading_stops_the_server_too() {
  let cancel = AtomicBool::new(false);
  let (outcome, pid) = std::thread::scope(|s| {
    s.spawn(|| {
      std::thread::sleep(Duration::from_millis(500));
      cancel.store(true, Ordering::Release);
    });
    run(fake("never-ready"), &cancel, Duration::from_secs(60), None, |_| {})
  });
  assert_eq!(outcome, Outcome::Cancelled);
  assert!(gone(pid));
}

#[test]
fn a_cancel_before_the_start_starts_nothing() {
  let cancel = AtomicBool::new(true);
  let (outcome, pid) = run(|_| panic!("nothing is started"), &cancel, Duration::from_secs(5), None, |_| {});
  assert_eq!(outcome, Outcome::Cancelled);
  assert_eq!(pid, None);
}

#[test]
fn a_server_that_exits_is_a_failure_said_in_words() {
  let cancel = AtomicBool::new(false);
  let (outcome, pid) = run(fake("exits"), &cancel, Duration::from_secs(10), None, |_| {});
  let Outcome::Failed { message } = outcome else { panic!("expected a failure, got {outcome:?}") };
  assert!(message.contains("stopped before it was ready"), "{message}");
  assert!(gone(pid));
}

#[test]
fn the_answer_is_cut_at_the_token_cap_even_when_the_server_ignores_it() {
  let cancel = AtomicBool::new(false);
  let (outcome, pid) = run(fake("chatty"), &cancel, Duration::from_secs(30), None, |_| {});
  let Outcome::Finished(m) = outcome else { panic!("expected a finished test, got {outcome:?}") };
  assert_eq!(m.tokens, MAX_TOKENS);
  assert!(m.capped);
  assert!(gone(pid));
}

#[test]
fn the_question_carries_the_watermark_bias_as_a_mentor_answer_does() {
  let cancel = AtomicBool::new(false);
  let bias = [(17u32, 6.0f32), (4242, 6.0)];
  let (outcome, pid) = run(fake("echo-bias"), &cancel, Duration::from_secs(20), Some(&bias), |_| {});
  let Outcome::Finished(m) = outcome else { panic!("expected a finished test, got {outcome:?}") };
  assert_eq!(m.answer, "[[17,6.0],[4242,6.0]]", "the server got the bias as [token id, bias] pairs");
  assert!(gone(pid));
  let (outcome, _) = run(fake("echo-bias"), &cancel, Duration::from_secs(20), None, |_| {});
  let Outcome::Finished(m) = outcome else { panic!("expected a finished test, got {outcome:?}") };
  assert_eq!(m.answer, "none", "without a bias the question carries none");
  assert_eq!(request_body(Some(&bias))["logit_bias"], serde_json::json!([[17, 6.0], [4242, 6.0]]));
  assert!(request_body(None).get("logit_bias").is_none());
}

/// A real model, run by hand: JOURNEYMAN_TRIAL_SERVER names a llama-server and JOURNEYMAN_TRIAL_MODEL a GGUF.
/// `cargo test --lib -- --ignored a_real_model --nocapture`
#[test]
#[ignore]
fn a_real_model_answers_within_the_bounds() {
  let (Ok(server), Ok(model)) = (std::env::var("JOURNEYMAN_TRIAL_SERVER"), std::env::var("JOURNEYMAN_TRIAL_MODEL")) else {
    return;
  };
  let server = std::path::PathBuf::from(server);
  let lib_dir = server.parent().unwrap().to_path_buf();
  let threads = test_threads(super::capabilities::probe_device().cpu_cores);
  let cancel = AtomicBool::new(false);
  let (outcome, pid) = run(
    |port| {
      std::process::Command::new(&server)
        .args(server_args(std::path::Path::new(&model), port, threads, true))
        .env(super::sidecar::API_KEY_ENV, super::sidecar::server_key())
        .env("LD_LIBRARY_PATH", &lib_dir)
        .current_dir(&lib_dir)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
    },
    &cancel,
    WALL_CLOCK_LIMIT,
    None,
    |_| {},
  );
  println!("threads {threads}: {outcome:#?}");
  assert!(matches!(outcome, Outcome::Finished(_)), "{outcome:?}");
  assert!(gone(pid));
}

#[test]
fn the_verdict_follows_the_thresholds() {
  assert_eq!(SPEED_THRESHOLDS, SpeedThresholds { usable: 3.0, comfortable: 8.0 });
  assert_eq!(verdict(0.0), Verdict::TooSlow);
  assert_eq!(verdict(2.9), Verdict::TooSlow);
  assert_eq!(verdict(f64::NAN), Verdict::TooSlow);
  assert_eq!(verdict(3.0), Verdict::Usable);
  assert_eq!(verdict(8.0), Verdict::Usable);
  assert_eq!(verdict(8.1), Verdict::Comfortable);
  assert!(!Verdict::TooSlow.may_be_chosen());
  assert!(Verdict::Usable.may_be_chosen() && Verdict::Comfortable.may_be_chosen());
}

#[test]
#[allow(clippy::assertions_on_constants)] // test verifies constant budget cap
fn the_server_runs_gently_one_core_short_with_a_small_context() {
  assert_eq!(test_threads(8), 7);
  assert_eq!(test_threads(2), 1);
  assert_eq!(test_threads(1), 1);
  assert_eq!(test_threads(0), 1);
  let args = server_args(std::path::Path::new("m.gguf"), 40123, 7, true);
  let joined = args.join(" ");
  for want in ["--port 40123", "-m m.gguf", "-c 1024", "--parallel 1", "--reasoning off", "--prio -1", "--threads 7", "--threads-batch 7"] {
    assert!(joined.contains(want), "{want} in {joined}");
  }
  assert!(!joined.contains("8081"), "never the mentor's port");
  assert!(joined.contains("--cors-origins ") && !joined.contains('*'), "no web origin but the app's: {joined}");
  assert!(!joined.contains(super::sidecar::server_key()), "the key is never on the command line");
  assert!(!joined.contains("--device"), "the GPU where there is one");
  assert!(server_args(std::path::Path::new("m.gguf"), 1, 1, false).join(" ").contains("--device none"));
  assert!(WALL_CLOCK_LIMIT <= Duration::from_secs(90));
  assert!(MAX_TOKENS <= 96);
}
