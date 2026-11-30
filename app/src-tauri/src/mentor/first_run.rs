//! The first-run record: what the device profile made of this machine, written at every launch.
//!
//! The tier, the model and the mentor's start all come from a probe and a few thresholds, and a learner whose mentor
//! is missing cannot say why. This file says it: the probed device, the budget, the tier, whether a local model is
//! allowed and why, the model chosen and whether it is on disk, how the model server started, and the speed of the
//! first answer. It stays on the computer (`diagnostics/first-run.json` in the app data folder, the launch before it
//! kept as `first-run.prev.json`); Help > Report a Problem shows it so the learner can send it, and nothing sends it
//! by itself. It holds no path and nothing the learner wrote: the model is named by its file name alone.

use super::capabilities::{Budget, Device};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const FILE: &str = "first-run.json";
const PREV_FILE: &str = "first-run.prev.json";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Sidecar {
  /// The model server was started in this session.
  pub started: bool,
  /// "gpu" (the server picks the graphics card when there is one) or "cpu"; None until it has started.
  pub backend: Option<String>,
  /// A start on the GPU failed and the server was started again on the processor.
  pub gpu_start_failed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FirstRun {
  /// Version of this record's shape, for whoever reads a report.
  pub schema: u32,
  pub app_version: String,
  /// "direct", "store", with "+updater" or "+qa-bridge" when the build has them.
  pub build_flavor: String,
  pub os: String,
  pub arch: String,
  pub device: Device,
  pub budget_params: Budget,
  pub tier: String,
  pub local_model_allowed: bool,
  /// In words: why the device may or may not run a local model.
  pub local_model_reason: String,
  /// The catalogue model this device would download and serve: a file name, never a path.
  pub model_file: String,
  pub model_present: bool,
  pub sidecar: Sidecar,
  /// The open pack's `mentor` setting; None until a pack has been opened.
  pub pack_mentor: Option<bool>,
  /// An estimate, characters / 4 over the whole time of the first answer (prompt reading included), not a
  /// measured decode rate; None until a first answer completes.
  pub first_answer_tokens_per_second: Option<f64>,
  /// The model file the learner chose as the mentor after testing this computer (user_override.rs), which is served
  /// in place of the estimate's; None while the estimate decides. `tier` and `local_model_allowed` stay the estimate's.
  #[serde(default, rename = "override")]
  pub user_override: Option<String>,
}

/// "direct" or "store", plus the features that change what the build does.
pub fn build_flavor() -> String {
  let mut flavor = String::from(if cfg!(feature = "app-store") { "store" } else { "direct" });
  if cfg!(feature = "updater") {
    flavor.push_str("+updater");
  }
  if cfg!(feature = "qa-bridge") {
    flavor.push_str("+qa-bridge");
  }
  flavor
}

/// Why this device may or may not run a local model, in the terms of the thresholds that decided it.
pub fn local_model_reason(device: &Device, tier: &str) -> String {
  if tier == "floor" {
    format!(
      "Floor tier: with no graphics card of 6 GB or more, a local model needs 16 GB of memory and 8 physical cores, and this device has {} GB, {} physical cores ({} threads) and {} GB of graphics memory.",
      device.ram_gb, device.cpu_cores, device.cpu_threads, device.vram_gb
    )
  } else {
    format!(
      "{} tier: {} GB of memory, {} physical cores ({} threads) and {} GB of graphics memory serve a local model.",
      tier, device.ram_gb, device.cpu_cores, device.cpu_threads, device.vram_gb
    )
  }
}

/// The record for this launch, from what the probe and the resolution found. The server has not started yet.
pub fn build(app_version: &str, device: Device, model_file: &str, model_present: bool) -> FirstRun {
  let budget_params = super::capabilities::budget_params(&device);
  let tier = super::capabilities::device_tier(&budget_params).to_string();
  FirstRun {
    schema: 2,
    app_version: app_version.to_string(),
    build_flavor: build_flavor(),
    os: std::env::consts::OS.to_string(),
    arch: std::env::consts::ARCH.to_string(),
    local_model_allowed: tier != "floor",
    local_model_reason: local_model_reason(&device, &tier),
    device,
    budget_params,
    tier,
    // A file name only: the learner's home folder is in the full path.
    model_file: model_file.to_string(),
    model_present,
    sidecar: Sidecar { started: false, backend: None, gpu_start_failed: false },
    pack_mentor: None,
    first_answer_tokens_per_second: None,
    user_override: super::settings::USER_OVERRIDE.current().map(|o| o.model_file),
  }
}

/// Write `record` into `dir`, first moving the record of the previous launch to `first-run.prev.json`.
pub fn write_rotating(dir: &Path, record: &FirstRun) -> Result<(), String> {
  std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  let current = dir.join(FILE);
  if current.exists() {
    std::fs::rename(&current, dir.join(PREV_FILE)).map_err(|e| e.to_string())?;
  }
  write_current(dir, record)
}

/// Rewrite the current record in place (the previous launch's stays where it is).
fn write_current(dir: &Path, record: &FirstRun) -> Result<(), String> {
  let json = serde_json::to_string_pretty(record).map_err(|e| e.to_string())?;
  std::fs::write(dir.join(FILE), json).map_err(|e| e.to_string())
}

/// Delete My Data: remove this launch's record and the one before it from `dir`, and stop writing this launch's (the
/// next launch writes a new one) when it is the record in `dir`. A missing file is already removed.
pub fn remove(dir: &Path) -> Result<(), String> {
  {
    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    if guard.as_ref().is_some_and(|s| s.dir == dir) {
      *guard = None;
    }
  }
  for name in [FILE, PREV_FILE] {
    crate::fsutil::remove_file_if_present(&dir.join(name))?;
  }
  Ok(())
}

/// The record in `dir`, if there is one and it reads.
pub fn read_current(dir: &Path) -> Option<FirstRun> {
  serde_json::from_str(&std::fs::read_to_string(dir.join(FILE)).ok()?).ok()
}

struct State {
  dir: PathBuf,
  record: FirstRun,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);

/// Start this launch's record: rotate the files and keep the record in memory so later facts can be added to it.
/// A record that cannot be written is logged and still kept, so the report can show it.
pub fn begin(dir: PathBuf, record: FirstRun) {
  if let Err(e) = write_rotating(&dir, &record) {
    log::warn!("The first-run record could not be written: {e}");
  }
  *STATE.lock().unwrap_or_else(|e| e.into_inner()) = Some(State { dir, record });
}

/// Add a fact to this launch's record and write it again. Does nothing before `begin`.
pub fn update(change: impl FnOnce(&mut FirstRun)) {
  let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
  let Some(state) = guard.as_mut() else { return };
  change(&mut state.record);
  if let Err(e) = write_current(&state.dir, &state.record) {
    log::warn!("The first-run record could not be updated: {e}");
  }
}

/// The model server was started, on the GPU where there is one or on the processor only.
pub fn sidecar_started(on_gpu: bool) {
  update(|r| {
    r.sidecar.started = true;
    r.sidecar.backend = Some(if on_gpu { "gpu" } else { "cpu" }.to_string());
  });
}

/// The server died on the GPU before it listened, and is started again on the processor.
pub fn gpu_start_failed() {
  update(|r| r.sidecar.gpu_start_failed = true);
}

/// The open pack's `mentor` setting (set_mentor_wanted).
pub fn pack_mentor(wanted: bool) {
  update(|r| r.pack_mentor = Some(wanted));
}

/// The learner chose a model after a test, or undid the choice (None).
pub fn set_override(model_file: Option<&str>) {
  update(|r| r.user_override = model_file.map(str::to_string));
}

/// The first completed mentor answer of the launch; later ones leave the record as it is.
#[tauri::command]
pub fn record_first_answer_speed(tokens_per_second: f64) {
  if !tokens_per_second.is_finite() || tokens_per_second <= 0.0 {
    return;
  }
  update(|r| {
    if r.first_answer_tokens_per_second.is_none() {
      r.first_answer_tokens_per_second = Some((tokens_per_second * 10.0).round() / 10.0);
    }
  });
}

/// The record of this launch, for Help > Report a Problem.
#[tauri::command]
pub fn first_run_record() -> Option<FirstRun> {
  STATE.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|s| s.record.clone())
}
