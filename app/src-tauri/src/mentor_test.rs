//! Options > Test This Computer for the Mentor: the commands behind the dialog (MentorTestModal.tsx), around the
//! bounded runner in mentor/trial.rs and the learner's choice in mentor/user_override.rs.
//!
//! One test at a time. While it runs the mentor is paused (its server stopped and kept stopped, `pause_mentor_for_test`)
//! and started again when the test ends, so the model under test never shares the computer's memory with the mentor's
//! model; the window says so before the test starts. The test's server is a process of its own on a port of its own,
//! with its own pidfile, so a crash in the middle of a test leaves nothing the next launch does not reclaim.

use crate::mentor::{self, capabilities, first_run, model, provenance, trial, user_override, watermark};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{Emitter, Manager};

static RUNNING: AtomicBool = AtomicBool::new(false);
static CANCEL: AtomicBool = AtomicBool::new(false);
/// The last test that finished, by model file: the only evidence `use_tested_model_as_mentor` accepts.
static LAST: Mutex<Option<(String, trial::Measured)>> = Mutex::new(None);

#[derive(Debug, Serialize)]
pub struct TestModel {
  pub file: String,
  pub params_b: f64,
  pub approx_bytes: u64,
  pub downloaded: bool,
  /// The estimate recommends it on this computer (model::recommended_for).
  pub recommended: bool,
  /// It fits in this computer's memory at all (model::fits_in_memory); a model that does not is not tested.
  pub fits_in_memory: bool,
}

#[derive(Debug, Serialize)]
pub struct Limits {
  pub seconds: u64,
  pub max_tokens: u32,
  pub context_tokens: u32,
  pub threads: u32,
}

#[derive(Debug, Serialize)]
pub struct TestEstimate {
  pub device: capabilities::Device,
  pub estimated_tier: String,
  /// In words, as the first-run record puts it.
  pub reason: String,
  /// The model the estimate gives this computer; None on the floor tier.
  pub estimated_model: Option<String>,
  /// The model the mentor uses now (the learner's choice or the estimate's); None when it runs no local model.
  pub mentor_model: Option<String>,
  pub models: Vec<TestModel>,
  #[serde(rename = "override")]
  pub user_override: Option<user_override::UserOverride>,
  pub thresholds: trial::SpeedThresholds,
  pub limits: Limits,
  pub prompt: &'static str,
  pub running: bool,
}

/// What the dialog shows before a test: the estimate, the catalogue with what is on disk, and the test's bounds.
#[tauri::command]
pub fn mentor_test_estimate(app: tauri::AppHandle) -> Result<TestEstimate, String> {
  let device = capabilities::probe_device();
  let estimated_tier = capabilities::device_tier(&capabilities::budget_params(&device)).to_string();
  let app_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
  let models = model::MENTOR_MODELS
    .iter()
    .map(|m| TestModel {
      file: m.file.to_string(),
      params_b: m.params_b,
      approx_bytes: m.approx_bytes,
      downloaded: app_dir.join(m.file).is_file(),
      recommended: model::recommended_for(m, &device),
      fits_in_memory: model::fits_in_memory(m, &device),
    })
    .collect();
  Ok(TestEstimate {
    reason: first_run::local_model_reason(&device, &estimated_tier),
    estimated_model: model::estimated_model_for(&device).map(|m| m.file.to_string()),
    mentor_model: capabilities::local_model_allowed().then(|| model::resolved_mentor_model().file.to_string()),
    models,
    user_override: mentor::settings::USER_OVERRIDE.current(),
    thresholds: trial::SPEED_THRESHOLDS,
    limits: Limits {
      seconds: trial::WALL_CLOCK_LIMIT.as_secs(),
      max_tokens: trial::MAX_TOKENS,
      context_tokens: trial::CONTEXT_TOKENS,
      threads: trial::test_threads(device.cpu_cores),
    },
    prompt: trial::PROMPT,
    running: RUNNING.load(Ordering::Acquire),
    estimated_tier,
    device,
  })
}

/// The model server beside the app's executable, where the bundle puts it (the shell plugin's sidecar looks there too).
fn llama_server_program() -> Option<std::path::PathBuf> {
  let exe = std::env::current_exe().ok()?;
  let dir = exe.parent()?;
  let dir = if dir.ends_with("deps") { dir.parent().unwrap_or(dir) } else { dir };
  let program = dir.join(format!("llama-server{}", std::env::consts::EXE_SUFFIX));
  program.is_file().then_some(program)
}

#[derive(Debug, Clone, Serialize)]
struct TestProgress {
  /// "pausing" (the mentor's server is being stopped), "loading" or "answering".
  phase: &'static str,
  elapsed_ms: u64,
  tokens: u32,
}

#[derive(Debug, Clone, Serialize)]
struct TestDone {
  model_file: String,
  outcome: trial::Outcome,
  /// The mentor was serving before the test and has been started again.
  mentor_resumed: bool,
  /// The finished answer's signed record, made as a mentor answer's is (provenance.rs). None when signing failed or
  /// nothing was answered; the window then marks the answer as AI-generated all the same, unsigned.
  provenance: Option<provenance::Provenance>,
}

/// `secs` since the epoch as an RFC 3339 time in UTC, the form the window gives a mentor answer's `created`.
fn rfc3339(secs: u64) -> String {
  let (y, mo, d, h, mi, s) = crate::crash::civil(secs);
  format!("{y:04}-{mo:02}-{d:02}T{h:02}:{mi:02}:{s:02}Z")
}

/// Sign and log the test's answer the way `mark_ai_text` signs a mentor answer, naming the model under test as
/// `serving_model` names the mentor's (the file's stem), so Help > Check AI-Generated Text finds it too.
fn mark_test_answer(base: &std::path::Path, model_file: &str, answer: &str, secs: u64) -> Option<provenance::Provenance> {
  let stem = std::path::Path::new(model_file).file_stem().map(|f| f.to_string_lossy().into_owned());
  provenance::mark(base, answer, stem, rfc3339(secs))
    .map_err(|e| log::warn!("The mentor test's answer could not be signed: {e}"))
    .ok()
}

/// Start a test of `model_file`, a downloaded catalogue model that fits in memory. Returns at once; the window hears
/// `mentor-test-progress` while it runs and `mentor-test-done` with the outcome.
#[tauri::command]
pub fn start_mentor_test(app: tauri::AppHandle, model_file: String) -> Result<(), String> {
  if !crate::mentor_wanted() {
    return Err("The mentor is off or the open pack has no mentor, so there is nothing to test.".into());
  }
  let chosen = model::MENTOR_MODELS
    .iter()
    .find(|m| m.file == model_file)
    .ok_or_else(|| format!("{model_file} is not a mentor model this app knows."))?;
  let device = capabilities::probe_device();
  if !model::fits_in_memory(chosen, &device) {
    return Err("This model does not fit in this computer's memory, so it is not tested.".into());
  }
  let model_path = app.path().app_data_dir().map_err(|e| e.to_string())?.join(chosen.file);
  if !model_path.is_file() {
    return Err("Download the model before testing it.".into());
  }
  let program = llama_server_program().ok_or("The model server is not part of this build, so no test can run.")?;
  if RUNNING.compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire).is_err() {
    return Err("A test is already running.".into());
  }
  CANCEL.store(false, Ordering::Release);
  let threads = trial::test_threads(device.cpu_cores);
  let on_gpu = !crate::SIDECAR_GPU_FAILED.load(Ordering::SeqCst);
  std::thread::spawn(move || {
    struct Done;
    impl Drop for Done {
      fn drop(&mut self) {
        RUNNING.store(false, Ordering::Release);
      }
    }
    let _done = Done;
    let emit = |p: TestProgress| {
      let _ = app.emit("mentor-test-progress", p);
    };
    emit(TestProgress { phase: "pausing", elapsed_ms: 0, tokens: 0 });
    let was_serving = crate::pause_mentor_for_test(&app);
    let pidfile = mentor::test_sidecar_pidfile(&app);
    if let Some(pf) = &pidfile {
      mentor::reclaim_pidfile(pf);
    }
    mentor::ensure_chat_template(&model_path);
    let lib_paths = crate::build_library_paths(&app);
    let backend_dir = crate::sidecar_backend_dir(&app);
    let spawn = |port: u16| {
      let mut cmd = std::process::Command::new(&program);
      cmd
        .args(trial::server_args(&model_path, port, threads, on_gpu))
        .env(mentor::API_KEY_ENV, mentor::test_server_key())
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
      if !lib_paths.is_empty() {
        cmd.env("LD_LIBRARY_PATH", &lib_paths).env("DYLD_LIBRARY_PATH", &lib_paths).env("PATH", &lib_paths);
      }
      if let Some(dir) = &backend_dir {
        cmd.current_dir(dir);
      }
      #[cfg(windows)]
      {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
      }
      let child = cmd.spawn()?;
      if let Some(pf) = &pidfile {
        let _ = std::fs::write(pf, child.id().to_string());
      }
      mentor::bind_sidecar_to_app(child.id());
      Ok(child)
    };
    // The word watermark, as a mentor answer gets it (watermark.rs): the model under test is the file this test
    // starts, so its own token list gives the bias. None when that list cannot be read, and the answer is still signed.
    let bias = watermark::bias_for_model(&model_path);
    let (outcome, started_pid) = trial::run(spawn, &CANCEL, trial::WALL_CLOCK_LIMIT, bias.as_deref(), |p| {
      emit(TestProgress {
        phase: match p.phase {
          trial::Phase::Loading => "loading",
          trial::Phase::Answering => "answering",
        },
        elapsed_ms: p.elapsed_ms,
        tokens: p.tokens,
      });
    });
    // The test's server is gone: the app's reaper must not keep its number.
    if let Some(pid) = started_pid {
      mentor::release_sidecar(pid);
    }
    if let Some(pf) = &pidfile {
      let _ = std::fs::remove_file(pf);
    }
    log::info!("Mentor test of {}: {:?}", chosen.file, outcome);
    let mut marked = None;
    if let trial::Outcome::Finished(m) = &outcome {
      *LAST.lock().unwrap_or_else(|e| e.into_inner()) = Some((chosen.file.to_string(), m.clone()));
      let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
      marked = app.path().app_data_dir().ok().and_then(|base| mark_test_answer(&base, chosen.file, &m.answer, now));
    }
    crate::resume_mentor_after_test(&app, was_serving);
    let _ = app.emit("mentor-test-done", TestDone { model_file: chosen.file.to_string(), outcome, mentor_resumed: was_serving, provenance: marked });
  });
  Ok(())
}

/// Stop the test now: its server is killed at once and its memory given back.
#[tauri::command]
pub fn cancel_mentor_test() {
  if RUNNING.load(Ordering::Acquire) {
    CANCEL.store(true, Ordering::Release);
  }
}

/// The app is quitting: stop a test and give it a moment to kill its server.
pub(crate) fn stop_for_exit() {
  cancel_mentor_test();
  let until = std::time::Instant::now() + std::time::Duration::from_secs(2);
  while RUNNING.load(Ordering::Acquire) && std::time::Instant::now() < until {
    std::thread::sleep(std::time::Duration::from_millis(50));
  }
}

/// Whether the last finished test lets `model_file` be chosen: it tested that model and found it at least usable.
fn tested_and_usable(last: Option<&(String, trial::Measured)>, model_file: &str) -> Result<f64, String> {
  match last {
    Some((file, m)) if file == model_file && m.verdict.may_be_chosen() => Ok(m.tokens_per_second),
    Some((file, _)) if file == model_file => Err("The test found this model too slow to use as the mentor.".into()),
    _ => Err("Test this model on this computer first.".into()),
  }
}

/// "Use this model as my mentor": the learner's click after a test that found the model at least usable. Saves the
/// choice (user_override.rs), writes it to the first-run record, and serves the model in place of the old one.
#[tauri::command]
pub fn use_tested_model_as_mentor(app: tauri::AppHandle, model_file: String) -> Result<user_override::UserOverride, String> {
  if RUNNING.load(Ordering::Acquire) {
    return Err("Wait for the test to finish.".into());
  }
  let speed = tested_and_usable(LAST.lock().unwrap_or_else(|e| e.into_inner()).as_ref(), &model_file)?;
  let chosen_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
  let choice = user_override::UserOverride { model_file: model_file.clone(), tokens_per_second: speed, chosen_at };
  mentor::settings::USER_OVERRIDE.set(choice.clone())?;
  // The later choice wins: a model chosen from the offered ones before this test no longer outranks it.
  mentor::settings::MODEL_CHOICE.clear()?;
  first_run::set_override(Some(&model_file));
  // Off the command's thread: stopping and starting the server waits for its port.
  std::thread::spawn(move || crate::restart_mentor(&app));
  Ok(choice)
}

/// The learner's choice in force, if any (Settings shows it).
#[tauri::command]
pub fn mentor_override() -> Option<user_override::UserOverride> {
  mentor::settings::USER_OVERRIDE.current()
}

/// Undo the choice from Settings: the estimate decides again, and the mentor serves what it gives (or nothing on the
/// floor tier).
#[tauri::command]
pub fn clear_mentor_override(app: tauri::AppHandle) -> Result<(), String> {
  mentor::settings::USER_OVERRIDE.clear()?;
  first_run::set_override(None);
  std::thread::spawn(move || crate::restart_mentor(&app));
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  fn measured(tps: f64) -> trial::Measured {
    trial::Measured {
      load_ms: 1,
      first_token_ms: 1,
      tokens: 10,
      tokens_per_second: tps,
      verdict: trial::verdict(tps),
      answer: "x".into(),
      capped: false,
    }
  }

  #[test]
  fn a_model_is_chosen_only_after_its_own_test_found_it_usable() {
    assert!(tested_and_usable(None, "a.gguf").is_err(), "no test, no choice");
    let usable = ("a.gguf".to_string(), measured(5.0));
    assert_eq!(tested_and_usable(Some(&usable), "a.gguf"), Ok(5.0));
    assert!(tested_and_usable(Some(&usable), "b.gguf").is_err(), "a test of another model does not count");
    let slow = ("a.gguf".to_string(), measured(1.0));
    assert!(tested_and_usable(Some(&slow), "a.gguf").unwrap_err().contains("too slow"));
  }

  #[test]
  fn the_test_answer_gets_a_signed_record_that_the_detector_finds() {
    let dir = tempfile::tempdir().unwrap();
    let answer = "A KeyError means the dictionary has no entry for SKU-1042.";
    let p = mark_test_answer(dir.path(), "Qwen3-4B-Instruct-2507-Q4_K_M.gguf", answer, 1_793_313_667).expect("signed");
    assert_eq!(p.generator, provenance::GENERATOR);
    assert_eq!(p.digital_source_type, provenance::DIGITAL_SOURCE_TYPE);
    assert_eq!(p.model.as_deref(), Some("Qwen3-4B-Instruct-2507-Q4_K_M"), "named as serving_model names the mentor's");
    assert_eq!(p.created, "2026-10-29T22:41:07Z");
    assert!(!p.sig.is_empty() && !p.key.is_empty());
    let found = provenance::detect(dir.path(), answer);
    assert!(found.found && found.whole && found.signature_valid, "{found:?}");
    assert_eq!(found.provenance, Some(p));
  }
}
