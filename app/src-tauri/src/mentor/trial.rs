//! The mentor test a learner starts from Options > Test This Computer for the Mentor.
//!
//! The device estimate (capabilities.rs) is deliberately conservative and never runs a model. This test does, once, on
//! request: it starts the chosen model in a model server of its own, asks one short question from the course's world,
//! and measures how long the model took to load, to begin answering and to write each token. A person on a borderline
//! machine can then see for themselves how a model answers there, and choose it (user_override.rs).
//!
//! The test is gentle and bounded, because a test that is too hard on a borderline machine could make it hot or slow it
//! to a halt. It uses one core fewer than the machine has, a small context, a short answer, and a low process
//! priority; a wall clock limit covers the load and the answer together; and a Cancel stops it at any moment. Every way
//! out (finished, cancelled, out of time, failed) ends the same way: the server process is killed and waited for, so
//! its memory is given back before the result is reported.
//!
//! This file holds the runner and its rules, with no Tauri in it, so the tests drive it with a fake server process.
//! The commands that start it in the app are in `crate::mentor_test`.

use serde::Serialize;
use std::io::BufRead;
use std::process::Child;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The one question the test asks: from the course's world, answerable in a few lines, the same for every model.
pub const PROMPT: &str =
  "A Python program stops with KeyError: 'SKU-1042' when it looks up a supplier's defect count in a dictionary. In two sentences, what does that error mean?";
const SYSTEM: &str = "You are a patient programming mentor. Answer plainly and briefly.";
/// The answer stops at this many tokens: enough to judge how a model writes, short enough to end quickly.
pub const MAX_TOKENS: u32 = 96;
/// A small context: the prompt and the answer fit in a few hundred tokens, and a smaller cache takes less memory.
pub const CONTEXT_TOKENS: u32 = 1024;
/// The whole test, the model's load included, ends by this time whatever happens.
pub const WALL_CLOCK_LIMIT: Duration = Duration::from_secs(90);

/// Speeds in tokens a second, in one place: below `usable` an answer takes too long to use as a mentor; from `usable`
/// up to `comfortable` it works but is slow; above `comfortable` it reads comfortably.
#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
pub struct SpeedThresholds {
  pub usable: f64,
  pub comfortable: f64,
}

pub const SPEED_THRESHOLDS: SpeedThresholds = SpeedThresholds { usable: 3.0, comfortable: 8.0 };

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Verdict {
  TooSlow,
  Usable,
  Comfortable,
}

impl Verdict {
  /// Usable or comfortable: the model may be chosen as the mentor.
  pub fn may_be_chosen(self) -> bool {
    self != Verdict::TooSlow
  }
}

pub fn verdict(tokens_per_second: f64) -> Verdict {
  if !tokens_per_second.is_finite() || tokens_per_second < SPEED_THRESHOLDS.usable {
    Verdict::TooSlow
  } else if tokens_per_second <= SPEED_THRESHOLDS.comfortable {
    Verdict::Usable
  } else {
    Verdict::Comfortable
  }
}

/// One core fewer than the machine has, and at least one, so the computer keeps a core for everything else.
pub fn test_threads(physical_cores: u32) -> u32 {
  physical_cores.saturating_sub(1).max(1)
}

/// The model server's arguments for the test: its own port, the small context, one slot, no thinking, no web page, a
/// low priority, the thread count for both reading the prompt and writing the answer, and no web origin but the app's
/// (only this process talks to it, with the launch's key, which the spawn puts in its environment). `on_gpu` false
/// keeps it on the processor (after the mentor's own server failed to start on the GPU this session).
pub fn server_args(model: &std::path::Path, port: u16, threads: u32, on_gpu: bool) -> Vec<String> {
  let mut args: Vec<String> = vec![
    "--host".into(),
    "127.0.0.1".into(),
    "--port".into(),
    port.to_string(),
    "-m".into(),
    model.to_string_lossy().into_owned(),
    "-c".into(),
    CONTEXT_TOKENS.to_string(),
    "--parallel".into(),
    "1".into(),
    "--reasoning".into(),
    "off".into(),
    "--no-webui".into(),
    "--prio".into(),
    "-1".into(),
    "--threads".into(),
    threads.to_string(),
    "--threads-batch".into(),
    threads.to_string(),
  ];
  if !on_gpu {
    args.extend(["--device".into(), "none".into()]);
  }
  // A model whose embedded template the server cannot load is given its own (model.rs ChatTemplate); the caller has
  // written the file (model::ensure_chat_template).
  args.extend(super::model::chat_template_args(model));
  args.extend(super::sidecar::cors_args(super::sidecar::DEFAULT_APP_ORIGIN));
  args
}

/// A port nothing listens on now, for the test's server (never the mentor's 8081).
pub fn free_port() -> std::io::Result<u16> {
  Ok(std::net::TcpListener::bind("127.0.0.1:0")?.local_addr()?.port())
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
  Loading,
  Answering,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Progress {
  pub phase: Phase,
  /// Since the server was started.
  pub elapsed_ms: u64,
  pub tokens: u32,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Measured {
  /// From the server's start until it answered as ready.
  pub load_ms: u64,
  /// From the question being sent until the first token arrived (the model reads the prompt in this time).
  pub first_token_ms: u64,
  pub tokens: u32,
  /// The writing speed after the first token.
  pub tokens_per_second: f64,
  pub verdict: Verdict,
  pub answer: String,
  /// The answer reached `MAX_TOKENS` and was cut there.
  pub capped: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Outcome {
  Finished(Measured),
  Cancelled,
  /// The wall clock limit was reached in this phase.
  TimedOut { phase: Phase, tokens: u32 },
  Failed { message: String },
}

/// Why the watchdog stopped the server, if it did.
const STOP_NONE: u8 = 0;
const STOP_CANCEL: u8 = 1;
const STOP_LIMIT: u8 = 2;

/// Run one test: start the server with `spawn` (given the port to listen on), wait for it to be ready, ask `PROMPT`,
/// read the answer as it streams, and stop the server. `cancel` is read throughout; `limit` bounds the whole run.
/// `logit_bias` is the word watermark for the model under test (watermark.rs), sent as a mentor answer sends it.
/// Returns the outcome and the pid of the server it started (gone by the time this returns).
pub fn run(
  spawn: impl FnOnce(u16) -> std::io::Result<Child>,
  cancel: &AtomicBool,
  limit: Duration,
  logit_bias: Option<&[(u32, f32)]>,
  mut progress: impl FnMut(Progress),
) -> (Outcome, Option<u32>) {
  if cancel.load(Ordering::Acquire) {
    return (Outcome::Cancelled, None);
  }
  let port = match free_port() {
    Ok(p) => p,
    Err(e) => return (Outcome::Failed { message: format!("No free port for the test: {e}") }, None),
  };
  let started = Instant::now();
  let deadline = started + limit;
  let child = match spawn(port) {
    Ok(c) => c,
    Err(e) => return (Outcome::Failed { message: format!("The model server could not be started: {e}") }, None),
  };
  let pid = child.id();
  let child = Arc::new(Mutex::new(child));
  let stop_reason = Arc::new(std::sync::atomic::AtomicU8::new(STOP_NONE));
  let done = Arc::new(AtomicBool::new(false));

  // The watchdog kills the server the moment the person cancels or the time is up, whatever the runner is waiting on:
  // a killed server closes its connection, so a read in progress ends at once instead of at its own timeout.
  std::thread::scope(|scope| {
    {
      let child = Arc::clone(&child);
      let stop_reason = Arc::clone(&stop_reason);
      let done = Arc::clone(&done);
      scope.spawn(move || {
        while !done.load(Ordering::Acquire) {
          let why = if cancel.load(Ordering::Acquire) {
            STOP_CANCEL
          } else if Instant::now() >= deadline {
            STOP_LIMIT
          } else {
            STOP_NONE
          };
          if why != STOP_NONE {
            stop_reason.store(why, Ordering::Release);
            let _ = child.lock().unwrap_or_else(|e| e.into_inner()).kill();
            return;
          }
          std::thread::sleep(Duration::from_millis(50));
        }
      });
    }

    let mut tokens_seen = 0u32;
    let mut phase = Phase::Loading;
    let result = drive(port, started, deadline, &child, &stop_reason, logit_bias, &mut |p: Progress| {
      phase = p.phase;
      tokens_seen = p.tokens;
      progress(p);
    });
    done.store(true, Ordering::Release);

    // Every way out stops the server and waits for it, so its memory is free before the result is reported.
    {
      let mut c = child.lock().unwrap_or_else(|e| e.into_inner());
      let _ = c.kill();
      let _ = c.wait();
    }
    let outcome = match stop_reason.load(Ordering::Acquire) {
      STOP_CANCEL => Outcome::Cancelled,
      STOP_LIMIT => Outcome::TimedOut { phase, tokens: tokens_seen },
      _ => match result {
        Ok(m) => Outcome::Finished(m),
        Err(message) => Outcome::Failed { message },
      },
    };
    (outcome, Some(pid))
  })
}

fn stopped(stop_reason: &std::sync::atomic::AtomicU8) -> bool {
  stop_reason.load(Ordering::Acquire) != STOP_NONE
}

fn ms(d: Duration) -> u64 {
  d.as_millis().min(u64::MAX as u128) as u64
}

/// The question as sent to the server. With `logit_bias` it carries the watermark, as useMentor.ts sends it with a
/// mentor answer; without one (a model whose token list could not be read) the answer is still signed, unwatermarked.
pub fn request_body(logit_bias: Option<&[(u32, f32)]>) -> serde_json::Value {
  let mut body = serde_json::json!({
    "messages": [
      { "role": "system", "content": SYSTEM },
      { "role": "user", "content": PROMPT },
    ],
    "max_tokens": MAX_TOKENS,
    "temperature": 0.2,
    "stream": true,
    "cache_prompt": false,
  });
  if let Some(bias) = logit_bias {
    body["logit_bias"] = serde_json::json!(bias);
  }
  body
}

/// The test proper, from waiting for the server to the last token. An Err is a failure unless the watchdog stopped the
/// server, which the caller tells apart.
fn drive(
  port: u16,
  started: Instant,
  deadline: Instant,
  child: &Mutex<Child>,
  stop_reason: &std::sync::atomic::AtomicU8,
  logit_bias: Option<&[(u32, f32)]>,
  progress: &mut dyn FnMut(Progress),
) -> Result<Measured, String> {
  let base = format!("http://127.0.0.1:{port}");
  let key = super::sidecar::test_server_key();
  let client = reqwest::blocking::Client::builder()
    .connect_timeout(Duration::from_secs(2))
    .build()
    .map_err(|e| e.to_string())?;

  // Loading: the server answers /health with 503 while it loads the model and 200 once it is ready.
  loop {
    if stopped(stop_reason) {
      return Err("stopped".into());
    }
    if let Ok(Some(status)) = child.lock().unwrap_or_else(|e| e.into_inner()).try_wait() {
      return Err(format!("The model server stopped before it was ready ({status})."));
    }
    let ready = client
      .get(format!("{base}/health"))
      .bearer_auth(key)
      .timeout(Duration::from_secs(1))
      .send()
      .is_ok_and(|r| r.status().is_success());
    if ready {
      break;
    }
    progress(Progress { phase: Phase::Loading, elapsed_ms: ms(started.elapsed()), tokens: 0 });
    std::thread::sleep(Duration::from_millis(250));
  }
  let load_ms = ms(started.elapsed());
  progress(Progress { phase: Phase::Answering, elapsed_ms: load_ms, tokens: 0 });

  let asked = Instant::now();
  let remaining = deadline.saturating_duration_since(asked) + Duration::from_secs(1);
  let response = client
    .post(format!("{base}/v1/chat/completions"))
    .bearer_auth(key)
    .timeout(remaining)
    .header("Content-Type", "application/json")
    .body(request_body(logit_bias).to_string())
    .send()
    .map_err(|e| format!("The question could not be sent: {e}"))?;
  if !response.status().is_success() {
    return Err(format!("The model server answered {}.", response.status()));
  }

  let mut answer = String::new();
  let mut tokens = 0u32;
  let mut first: Option<Instant> = None;
  let mut last = asked;
  let mut capped = false;
  let mut server_speed: Option<f64> = None;
  let mut reader = std::io::BufReader::new(response);
  let mut line = String::new();
  loop {
    line.clear();
    let n = reader.read_line(&mut line).map_err(|e| format!("The answer stopped arriving: {e}"))?;
    if n == 0 {
      break;
    }
    let Some(data) = line.trim().strip_prefix("data:").map(str::trim) else { continue };
    if data == "[DONE]" {
      break;
    }
    let Ok(chunk) = serde_json::from_str::<serde_json::Value>(data) else { continue };
    let choice = &chunk["choices"][0];
    if let Some(text) = choice["delta"]["content"].as_str().filter(|t| !t.is_empty()) {
      let now = Instant::now();
      first.get_or_insert(now);
      last = now;
      tokens += 1;
      answer.push_str(text);
      progress(Progress { phase: Phase::Answering, elapsed_ms: ms(started.elapsed()), tokens });
    }
    if choice["finish_reason"].as_str() == Some("length") {
      capped = true;
    }
    // llama.cpp reports its own measured writing speed on the last chunk; it is the more exact number.
    if let Some(speed) = chunk["timings"]["predicted_per_second"].as_f64().filter(|s| s.is_finite() && *s > 0.0) {
      server_speed = Some(speed);
    }
    // A server that ignores max_tokens is stopped here all the same.
    if tokens >= MAX_TOKENS {
      capped = true;
      break;
    }
  }
  let Some(first) = first else {
    return Err("The model answered with no text.".into());
  };
  let own_speed = if tokens >= 2 && last > first {
    f64::from(tokens - 1) / (last - first).as_secs_f64()
  } else {
    f64::from(tokens) / (last - asked).as_secs_f64().max(0.001)
  };
  let tokens_per_second = (server_speed.unwrap_or(own_speed) * 10.0).round() / 10.0;
  Ok(Measured {
    load_ms,
    first_token_ms: ms(first - asked),
    tokens,
    tokens_per_second,
    verdict: verdict(tokens_per_second),
    answer: answer.trim().to_string(),
    capped,
  })
}
