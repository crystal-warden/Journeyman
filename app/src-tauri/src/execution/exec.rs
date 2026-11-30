//! Handles the execution of binaries produced within the workspace.

use super::*;
use crate::sandbox;
use crate::toolchain;
use crate::workspace::*;
use crate::{ToolOutput, InteractiveStart, MAX_OUTPUT_BYTES};


/// How the terminal runs a program the learner built in the workspace (`./tally`), as decided by the active pack.
pub struct WorkspaceExecutableRun {
  pub cmd: std::process::Command,
  pub limits: sandbox::ResourceLimits,
  /// The run has no sandbox: the ledger records it as `run (host mode)`.
  pub host: bool,
}

/// The active pack's toolchain when it may run the learner's own programs in host mode, Ok(None) when they run
/// confined, or the terminal's refusal. `spec` is what the webview sent; host mode survives only through
/// `toolchain::require_attested_sandbox_mode` against the active pack `pack_id`'s installed or attested manifest, the same attestation the pack's own
/// commands go through, so a placed manifest or a webview claim never reaches it, and a pack that declares host mode
/// without that attestation has its programs refused, as its commands are, rather than run confined.
pub fn host_mode_spec_for_executables(app_data_dir: &std::path::Path, pack_id: Option<&str>, spec: Option<&toolchain::Toolchain>) -> Result<Option<toolchain::Toolchain>, String> {
  let Some(spec) = spec else { return Ok(None) };
  Ok(Some(toolchain::require_attested_sandbox_mode(app_data_dir, pack_id, spec)?).filter(|s| s.host_mode()))
}

/// The invocation for a workspace program. A program built inside a host-mode pack (a binary whose RUNPATH is
/// the toolchain's `lib/` and whose allocator reserves more address space than the cage allows) runs as that pack's
/// commands run: unconfined through `wrap_host_mode_command_in`, with the pack's `run` command limits (no
/// address-space limit) and its `run.env`, `PATH` and scratch folder. Every other program (`host` None) is confined
/// with the default limits, exactly as before. `interactive` raises the wall clock to the ceiling, since a person may
/// be typing.
pub fn workspace_executable_invocation(
  host: Option<&toolchain::Toolchain>,
  toolchain_root: Option<&std::path::Path>,
  ws_dir: &std::path::Path,
  exe_path: &std::path::Path,
  argv: &[String],
  work_dir: &std::path::Path,
  interactive: bool,
) -> WorkspaceExecutableRun {
  if let Some(spec) = host.filter(|s| s.host_mode()) {
    let declared = spec.command("run").and_then(|c| c.limits.as_ref());
    let mut limits = toolchain::CommandLimits::resource_limits_for(spec, declared);
    if interactive {
      limits.wall_secs = sandbox::ResourceLimits::CEILING.wall_secs;
    }
    let cmd = toolchain_sandbox_invocation_net(ws_dir, exe_path, toolchain_root, spec, argv, &limits, None, Some(work_dir), false);
    return WorkspaceExecutableRun { cmd, limits, host: true };
  }
  let mut limits = sandbox::ResourceLimits::default();
  if interactive {
    limits.wall_secs = sandbox::ResourceLimits::CEILING.wall_secs;
  }
  let profile = sandbox::SandboxProfile::detect(None);
  let cmd = sandbox::wrap_with_bwrap_in(exe_path, argv, ws_dir, &[], &profile.extra_ro_paths, &limits, Some(work_dir));
  WorkspaceExecutableRun { cmd, limits, host: false }
}

/// The attested host-mode spec for a workspace program and the toolchain root its `run.env` placeholders resolve
/// against; the root is looked up only in host mode, so a confined pack's run does no toolchain resolution.
fn executable_mode(app: &tauri::AppHandle, toolchain: Option<&toolchain::Toolchain>) -> Result<(Option<toolchain::Toolchain>, Option<std::path::PathBuf>), String> {
  let host = host_mode_spec_for_executables(&app_data_base(app), toolchain::active_pack().as_deref(), toolchain)?;
  let root = host.as_ref().and_then(|s| toolchain::resolve_bundled_toolchain_program(app, s, None).1);
  Ok((host, root))
}

/// The program the terminal's `./program` names: the workspace folder and the path of the program inside it, checked to
/// exist, to be a file and, on Unix, to be executable.
fn workspace_executable(
  app: &tauri::AppHandle,
  relative_path: &str,
  cwd: Option<&str>,
) -> Result<(std::path::PathBuf, std::path::PathBuf), String> {
  let target_rel = resolve_workspace_path(cwd.unwrap_or(""), relative_path)?;
  let ws_dir = get_workspace_dir(app)?;
  let exe_path = contained_path(&ws_dir, &target_rel)?;
  if !exe_path.exists() {
    return Err(format!("{relative_path}: no such file or directory"));
  }
  if exe_path.is_dir() {
    return Err(format!("{relative_path}: is a directory"));
  }

  #[cfg(unix)]
  {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(meta) = exe_path.metadata() {
      if meta.permissions().mode() & 0o111 == 0 {
        return Err(format!("{relative_path}: permission denied (not executable)"));
      }
    }
  }
  Ok((ws_dir, exe_path))
}

#[tauri::command]
pub fn run_workspace_executable(
  app: tauri::AppHandle,
  relative_path: String,
  args: Option<Vec<String>>,
  cwd: Option<String>,
  run_id: Option<String>,
  toolchain: Option<toolchain::Toolchain>,
) -> Result<InteractiveStart, String> {
  use tauri::Emitter;
  let (ws_dir, exe_path) = workspace_executable(&app, &relative_path, cwd.as_deref())?;

  let work_dir = resolve_working_dir(&ws_dir, cwd.as_deref())?;
  let argv: Vec<String> = args.unwrap_or_default();
  let (host, root) = executable_mode(&app, toolchain.as_ref())?;
  let WorkspaceExecutableRun { cmd, limits, host } =
    workspace_executable_invocation(host.as_ref(), root.as_deref(), &ws_dir, &exe_path, &argv, &work_dir, true);

  let emitter = app.clone();
  interactive::start_with_id_guarded(
    run_id.as_deref().unwrap_or("default"),
    cmd,
    &limits,
    std::sync::Arc::new(move |event| {
      // A program run without the sandbox is recorded as such, so the ledger never shows it as a confined run.
      if let (true, interactive::InteractiveEvent::Exit { success, .. }) = (host, &event) {
        crate::ledger::observed::observe_in_mode("run", *success, true);
      }
      let _ = emitter.emit("interactive", event);
    }),
    sandbox::DiskGuard::for_limits(&ws_dir, &limits),
  )?;
  Ok(InteractiveStart { started: true, prepare: None })
}

#[tauri::command(async)]
pub fn run_workspace_executable_direct(
  app: tauri::AppHandle,
  relative_path: String,
  args: Option<Vec<String>>,
  cwd: Option<String>,
  toolchain: Option<toolchain::Toolchain>,
) -> Result<ToolOutput, String> {
  let (ws_dir, exe_path) = workspace_executable(&app, &relative_path, cwd.as_deref())?;

  let work_dir = resolve_working_dir(&ws_dir, cwd.as_deref())?;
  let argv: Vec<String> = args.unwrap_or_default();
  let (host, root) = executable_mode(&app, toolchain.as_ref())?;
  run_workspace_executable_in(host.as_ref(), root.as_deref(), &ws_dir, &exe_path, &argv, &work_dir)
}

/// The terminal's `./program` run once the workspace, the program and the pack's attested mode are resolved: the
/// invocation [`workspace_executable_invocation`] builds, its disk guard, and the ledger's record of a host-mode run.
/// Separated from the Tauri command so the tests run exactly this.
pub fn run_workspace_executable_in(
  host: Option<&toolchain::Toolchain>,
  toolchain_root: Option<&std::path::Path>,
  ws_dir: &std::path::Path,
  exe_path: &std::path::Path,
  argv: &[String],
  work_dir: &std::path::Path,
) -> Result<ToolOutput, String> {
  let WorkspaceExecutableRun { cmd, limits, host } =
    workspace_executable_invocation(host, toolchain_root, ws_dir, exe_path, argv, work_dir, false);
  // The disk guard is created before the run (it records the start time) and consulted after it: a run that wrote more
  // than its budget to the workspace loses its own over-budget files, and the learner is told in the output.
  let guard = sandbox::DiskGuard::for_limits(ws_dir, &limits);
  let mut out = sandbox::run_sandboxed_command_with(cmd, &limits, MAX_OUTPUT_BYTES)?;
  if let Some(reclaimed) = guard.as_ref().and_then(|g| g.reclaim()) {
    out.stderr.push_str(&reclaimed.notice(guard.as_ref().map(|g| g.budget_mb()).unwrap_or(0)));
  }
  if host && !out.stopped {
    crate::ledger::observed::observe_in_mode("run", out.success, true);
  }
  Ok(out)
}
