//! The app's log, kept in every build so a learner can send it with a problem report. No telemetry: the file stays
//! on the computer until the learner chooses to send it.
//!
//! Written to the platform's log folder for the app (Tauri's `app_log_dir`), at most 2 MB, keeping the previous
//! file when it rotates. A debug build also prints to the terminal it was started from.

use tauri::Manager;

/// The logger plugin: the log folder always, the terminal too in a debug build.
pub fn plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
  use tauri_plugin_log::{RotationStrategy, Target, TargetKind};
  let mut targets = vec![Target::new(TargetKind::LogDir { file_name: Some("journeyman".into()) })];
  if cfg!(debug_assertions) {
    targets.push(Target::new(TargetKind::Stdout));
  }
  tauri_plugin_log::Builder::new()
    .clear_targets()
    .targets(targets)
    .level(log::LevelFilter::Info)
    .max_file_size(2_000_000)
    .rotation_strategy(RotationStrategy::KeepSome(2))
    .build()
}

/// Open the log folder in the platform's file manager (Help > Show Log Folder), creating it if no log exists yet.
#[tauri::command]
pub fn reveal_log_folder(app: tauri::AppHandle) -> Result<String, String> {
  let dir = app.path().app_log_dir().map_err(|e| e.to_string())?;
  reveal_folder(&dir)
}

/// Open `dir` in the platform's file manager, creating it first. Also the crash reports' folder (crash.rs).
pub(crate) fn reveal_folder(dir: &std::path::Path) -> Result<String, String> {
  std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
  let opener = if cfg!(target_os = "macos") {
    "open"
  } else if cfg!(target_os = "windows") {
    "explorer"
  } else {
    "xdg-open"
  };
  let mut child = std::process::Command::new(opener).arg(dir).spawn().map_err(|e| format!("could not open {}: {e}", dir.display()))?;
  // Reaped when it exits, so each click leaves no zombie behind.
  std::thread::spawn(move || child.wait());
  Ok(dir.to_string_lossy().into_owned())
}
