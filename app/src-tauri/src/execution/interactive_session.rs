//! Manages the state and I/O for interactive terminal sessions.

use super::*;
use crate::sandbox;
use crate::toolchain;
use crate::workspace::*;
use crate::{InteractiveStart, PreparedRun};

/// Run a toolchain command interactively: stdin stays open, output streams as `interactive` events,
/// and the terminal sends lines, ends input, or stops it. Same sandbox and rlimits as any run, so the
/// CPU budget still stops a runaway loop; the wall clock is the ceiling, because a person is typing.
#[tauri::command(async)]
pub fn run_interactive(
  app: tauri::AppHandle,
  toolchain: Option<toolchain::Toolchain>,
  command: String,
  args: Option<Vec<String>>,
  learner_env: Option<std::collections::BTreeMap<String, String>>,
  working_dir: Option<String>,
  run_id: Option<String>,
) -> Result<InteractiveStart, String> {
  use tauri::Emitter;
  // Host mode only as an installed pack attests it; a declared but unattested host mode is refused, never confined.
  let spec = toolchain::require_attested_sandbox_mode(&app_data_base(&app), toolchain::active_pack().as_deref(), &toolchain.unwrap_or_else(toolchain::rust_toolchain_spec))?;
  let ws_dir = get_workspace_dir(&app)?;
  let cmd_spec = spec.command(&command);
  let prog_override = cmd_spec.and_then(|c| c.program.as_deref());
  let (binary_bin, toolchain_root) = toolchain::resolve_bundled_toolchain_program(&app, &spec, prog_override);
  let work_dir = resolve_working_dir(&ws_dir, working_dir.as_deref())?;
  let (argv, mut limits, prepared, effective_env) =
    match prepare_toolchain_run(&ws_dir, &binary_bin, toolchain_root.clone(), &spec, &command, args, learner_env.as_ref(), working_dir.as_deref())? {
      PreparedRun::Ready { argv, limits, prepared, env } => (argv, limits, prepared, env),
      PreparedRun::Failed(out) => return Ok(InteractiveStart { started: false, prepare: Some(out) }),
    };
  limits.wall_secs = sandbox::ResourceLimits::CEILING.wall_secs;
  let loopback = cmd_spec.map(|c| c.loopback).unwrap_or(false);
  let cmd = toolchain_sandbox_invocation_net(&ws_dir, &binary_bin, toolchain_root.as_deref(), &spec, &argv, &limits, Some(&effective_env), Some(&work_dir), loopback);
  let emitter = app.clone();
  interactive::start_with_id_guarded(
    run_id.as_deref().unwrap_or("default"),
    cmd,
    &limits,
    std::sync::Arc::new(move |event| {
      let _ = emitter.emit("interactive", event);
    }),
    sandbox::DiskGuard::for_limits(&ws_dir, &limits),
  )?;
  Ok(InteractiveStart { started: true, prepare: prepared })
}

#[tauri::command(async)]
pub fn interactive_input(line: String, run_id: Option<String>, newline: Option<bool>) -> Result<(), String> {
  interactive::send_text_id(run_id.as_deref(), &line, newline.unwrap_or(true))
}

#[tauri::command]
pub fn interactive_eof(run_id: Option<String>) -> Result<(), String> {
  interactive::close_input_id(run_id.as_deref())
}

#[tauri::command]
pub fn interactive_stop(run_id: Option<String>) -> Result<(), String> {
  interactive::stop_id(run_id.as_deref())
}
