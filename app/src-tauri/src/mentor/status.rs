//! The mentor's one status, as the app reports it and the window shows it live.
//!
//! Before this the window knew only whether a model file was on disk and, by asking, whether a port was up, so a
//! server that died (an antivirus program quarantined its executable seconds after it started listening, measured on
//! Windows) read as "no model" and the download was offered again. The state is derived here from the facts the app
//! already holds (a download under way, the model on disk, whether a server was started and is still ours, the port it
//! reported, whether its executable is still where the app expects it), by one pure function the tests drive. The
//! command `mentor_status` answers it and the event `mentor-status` carries it at every transition.

use serde::Serialize;
use std::sync::atomic::{AtomicBool, AtomicI32, Ordering};

/// The event the webview listens for; its payload is a `MentorStatus`.
pub const STATUS_EVENT: &str = "mentor-status";

/// Why a model that is on disk is not being served.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StopReason {
  /// The llama-server file is no longer where the app expects it: most likely antivirus software quarantined it.
  ServerMissing,
  /// The server ran and ended, or was stopped.
  Exited,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum MentorStatus {
  /// No model file is on disk and none is being downloaded.
  NotDownloaded,
  /// The model is being downloaded, `percent` of the way (0 to 100).
  Downloading { percent: u8 },
  /// The server was started and has not yet reported a port: the model is loading.
  Starting { model: Option<String> },
  /// The server is listening and `model` answers.
  Ready { model: Option<String> },
  /// The model is on disk and no server is serving it. `server_path` is where the app expects llama-server.
  Stopped { reason: StopReason, model: Option<String>, server_path: String },
}

/// What the status is derived from.
#[derive(Debug, Clone)]
pub struct Facts {
  /// The percent of a model download under way, if one is.
  pub downloading: Option<u8>,
  /// The installed model's name, if a model file is on disk.
  pub model: Option<String>,
  /// A server this app started is still running (its handle is held).
  pub running: bool,
  /// The port that server reported, if it has.
  pub port: Option<u16>,
  /// A start has been attempted since the last stop, so a server that is not running has ended rather than not begun.
  pub attempted: bool,
  /// The mentor is meant to run on this computer now: the pack wants one, the tier allows a model, no test holds it.
  pub wanted: bool,
  /// The llama-server file exists where the app expects it.
  pub server_file_exists: bool,
  /// Where the app expects llama-server, for the notice that names the file.
  pub server_path: String,
}

/// The status the facts add up to.
pub fn derive(f: &Facts) -> MentorStatus {
  if f.running {
    return match f.port {
      Some(_) => MentorStatus::Ready { model: f.model.clone() },
      None => MentorStatus::Starting { model: f.model.clone() },
    };
  }
  if let Some(percent) = f.downloading {
    return MentorStatus::Downloading { percent: percent.min(100) };
  }
  if f.model.is_none() {
    return MentorStatus::NotDownloaded;
  }
  // A model is on disk and nothing is serving it. Before the first start of a mentor that is meant to run, it is about to be.
  if f.wanted && !f.attempted && f.server_file_exists {
    return MentorStatus::Starting { model: f.model.clone() };
  }
  let reason = if f.server_file_exists { StopReason::Exited } else { StopReason::ServerMissing };
  MentorStatus::Stopped { reason, model: f.model.clone(), server_path: f.server_path.clone() }
}

/// Where the app expects the llama-server file: beside its own executable, which is where Tauri's shell plugin resolves
/// a sidecar (the target triple is stripped from the name at bundling).
pub fn expected_server_path() -> std::path::PathBuf {
  let name = format!("llama-server{}", std::env::consts::EXE_SUFFIX);
  std::env::current_exe()
    .ok()
    .and_then(|exe| exe.parent().map(|d| d.join(&name)))
    .unwrap_or_else(|| std::path::PathBuf::from(name))
}

/// The percent of the model download under way, or -1 when none is.
static DOWNLOAD_PERCENT: AtomicI32 = AtomicI32::new(-1);
/// A server start has been attempted since the last stop.
static ATTEMPTED: AtomicBool = AtomicBool::new(false);

/// A download reported `percent`. True when the whole percent changed, so the event is sent once per percent and not
/// for every chunk.
pub fn download_progress(percent: f64) -> bool {
  let now = percent.clamp(0.0, 100.0) as i32;
  DOWNLOAD_PERCENT.swap(now, Ordering::SeqCst) != now
}

/// The download ended (completed, failed or cancelled).
pub fn download_ended() {
  DOWNLOAD_PERCENT.store(-1, Ordering::SeqCst);
}

pub fn downloading() -> Option<u8> {
  Some(DOWNLOAD_PERCENT.load(Ordering::SeqCst)).filter(|p| *p >= 0).map(|p| p as u8)
}

/// A server start is being attempted (`true`), or the server was stopped on purpose (`false`).
pub fn set_attempted(attempted: bool) {
  ATTEMPTED.store(attempted, Ordering::SeqCst);
}

pub fn attempted() -> bool {
  ATTEMPTED.load(Ordering::SeqCst)
}
