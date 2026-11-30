//! Turning a learner's command into a validated toolchain run: its arguments, its learner environment, its preparation step, and its outcome.

use crate::sandbox;
use crate::toolchain;
use crate::workspace::*;
use crate::{ToolOutput, PreparedRun, MAX_OUTPUT_BYTES};
use crate::toolchain::{
  build_sandbox_path_with, ensure_toolchain_cached, pack_scoped_toolchain_roots,
  resolve_bundled_toolchain_program, resolve_placeholders,
  resolve_toolchain_root_scoped, rust_toolchain_spec, toolchain_search_roots, vendor_beside,
  Toolchain,
};

/// `rustc --version` / `cargo --version` for the terminal — the REAL bundled binaries, so the
/// installation walkthrough's version checks show the toolchain the learner actually has, not a
/// string typed into a component. Version printing needs no workspace and no sandbox mounts;
/// it still goes through the output cap so a broken binary cannot flood the pane.
/// The resolved toolchain binary's `--version` line, for the honest, non-blocking `min_version`
/// check (and the literal `rustc --version` / `cargo --version` a learner can type).
///
/// Generic over the pack's declared toolchain, so a `python` pack's floor is checked exactly like a
/// `rust` one — the previous hard-coded `rustc`/`cargo` allowlist rejected `python3`, so a PrismPath
/// (or any host-python) pack running on an interpreter below its `min_version` warned about nothing.
/// The binary is resolved through the SAME path the runner uses (bundled-wins, else host,
/// Windows-alias-aware via `resolve_host_binary`), so the version reported is the version that will
/// actually run. `tool` overrides the probed binary (rustc and cargo are two binaries in one rust
/// toolchain); absent, the pack's declared `binary` is used. The toolchain's own `run.env` is applied
/// (on Windows `PYTHONUTF8=1` keeps a UTF-8-printing tool from dying on a cp1252 pipe), and both
/// stdout and stderr are read because some tools print `--version` to stderr.
#[tauri::command(async)]
pub fn tool_version(
  app: tauri::AppHandle,
  toolchain: Option<toolchain::Toolchain>,
  tool: Option<String>,
) -> Result<String, String> {
  let spec = toolchain.unwrap_or_else(rust_toolchain_spec);
  let (bin, root) = probe_binary(&app, &spec, tool);
  run_version_probe(&bin, &spec, root.as_deref())
}

/// The budget of a version probe: a run's default wall clock and CPU time, without the address-space limit (a host-mode
/// toolchain's runtime reserves more virtual memory than that limit allows, as its runs do).
const VERSION_PROBE_LIMITS: sandbox::ResourceLimits =
  sandbox::ResourceLimits { wall_secs: 15, cpu_secs: 10, address_space_mb: 1024, file_mb: 50, extra_procs: sandbox::ResourceLimits::DEFAULT_PROC_MARGIN, address_rlimit: false, disk_mb: 512 };

/// `bin --version`, run as [`tool_version`] runs it when a pack opens. The binary is the pack's, so the probe gets what
/// a run gets and no more: the `host_env_passed` allowlist plus the pack's own `run.env` (`${root}`/`${vendor}`
/// resolved; a probe has no workspace), never the app's whole environment with its tokens and session sockets; stdin
/// closed, inherited descriptors closed, its own process group, the wall clock and CPU limit above, and its output
/// capped. It is not wrapped in the cage: a host-mode toolchain could not start there, and the probe runs no learner
/// code.
pub fn run_version_probe(bin: &std::path::Path, spec: &toolchain::Toolchain, root: Option<&std::path::Path>) -> Result<String, String> {
  let mut cmd = std::process::Command::new(bin);
  cmd.arg("--version");
  crate::sandbox::sandbox::scrub_host_env(&mut cmd);
  if let Some(run) = &spec.run {
    let vendor = vendor_beside(root);
    for (k, v) in &run.env {
      // A version probe has no workspace; resolve `${root}`/`${vendor}` only. Entries whose
      // placeholders don't resolve (e.g. `PYTHONPATH=${root}/…` under a host toolchain) self-skip.
      if let Some(val) = resolve_placeholders(v, root, vendor.as_deref(), std::path::Path::new(".")) {
        cmd.env(k, val);
      }
    }
  }
  #[cfg(unix)]
  crate::sandbox::sandbox::close_inherited_fds_on_exec(&mut cmd, None);
  let out = sandbox::run_sandboxed_command_with(cmd, &VERSION_PROBE_LIMITS, 4096)
    .map_err(|e| format!("{} failed to run: {e}", bin.display()))?;
  let mut text = out.stdout.trim().to_string();
  if text.is_empty() {
    text = out.stderr.trim().to_string();
  }
  text.truncate(200);
  if text.is_empty() {
    return Err(format!("{} printed nothing", bin.display()));
  }
  Ok(text)
}

/// The binary a probe runs and the bundled toolchain root it came from (None: the learner's own, from PATH).
fn probe_binary(app: &tauri::AppHandle, spec: &toolchain::Toolchain, tool: Option<String>) -> (std::path::PathBuf, Option<std::path::PathBuf>) {
  let binary = tool
    .filter(|t| !t.is_empty())
    .or_else(|| spec.binary.clone())
    .unwrap_or_else(|| "cargo".into());
  ensure_toolchain_cached(app, spec, &binary);
  let roots = toolchain_search_roots(app, spec);
  let scoped = pack_scoped_toolchain_roots(app);
  let allow_host = spec.fulfill.as_deref() == Some("host");
  resolve_toolchain_root_scoped(&roots, &scoped, &binary, spec.bundle_dir.is_some(), allow_host)
}

/// Where the pack's toolchain comes from on this machine: the pack's own (`bundled`) or the learner's, found on
/// PATH. The terminal says so when it is the learner's own, which the pack's lessons were not checked against.
#[derive(serde::Serialize)]
pub struct ToolchainOrigin {
  pub bundled: bool,
  pub binary: String,
}

#[tauri::command]
pub fn toolchain_origin(app: tauri::AppHandle, toolchain: Option<toolchain::Toolchain>) -> ToolchainOrigin {
  let spec = toolchain.unwrap_or_else(rust_toolchain_spec);
  let (bin, root) = probe_binary(&app, &spec, None);
  ToolchainOrigin { bundled: root.is_some(), binary: bin.to_string_lossy().into_owned() }
}

/// The assembled argv, plus the declared-flag arguments alone (what a `prepare` step inherits).
pub fn assemble_toolchain_parts(
  cmd_spec: &toolchain::ToolchainCommand,
  args: Option<Vec<String>>,
) -> Result<(Vec<String>, Vec<String>), String> {
  let charset_ok =
    |a: &str| !a.is_empty() && a.chars().all(|c| c.is_ascii_alphanumeric() || "@._+-/".contains(c));
  let args = args.unwrap_or_default();
  let mut argv: Vec<String> = match (&cmd_spec.bare_argv, args.is_empty()) {
    (Some(bare), true) => bare.clone(),
    _ => cmd_spec.argv.clone(),
  };
  let mut flag_args: Vec<String> = Vec::new();
  let mut passthrough = cmd_spec.program.is_some() && cmd_spec.passthrough_args;
  let mut args = args.into_iter();
  while let Some(arg) = args.next() {
    if arg == "--" && !passthrough && cmd_spec.passthrough_args {
      passthrough = true;
      argv.push(arg);
      continue;
    }
    // Before `--`, an option is accepted only if the pack declared it, by exact spelling. A `value`
    // flag consumes the next argument, which must itself be a clean positional (never a flag).
    if !passthrough && arg.starts_with('-') {
      match cmd_spec.flags.get(&arg) {
        Some(toolchain::FlagKind::Switch) => {
          flag_args.push(arg.clone());
          argv.push(arg);
        }
        Some(toolchain::FlagKind::Value) => {
          let value = args.next().ok_or_else(|| format!("{arg} needs a value"))?;
          if !charset_ok(&value) || value.starts_with('-') {
            return Err(format!("argument not allowed: {value}"));
          }
          flag_args.extend([arg.clone(), value.clone()]);
          argv.push(arg);
          argv.push(value);
        }
        None => return Err(format!("argument not allowed: {arg}")),
      }
      continue;
    }
    if !charset_ok(&arg) {
      return Err(format!("argument not allowed: {arg}"));
    }
    argv.push(arg);
  }
  Ok((argv, flag_args))
}

/// Validate learner environment variable overrides against the spec's `learner_env`.
pub fn validate_learner_env(
  spec: &toolchain::Toolchain,
  learner_env: &std::collections::BTreeMap<String, String>,
) -> Result<(), String> {
  let declared = spec.run.as_ref().map(|r| &r.learner_env);
  for (k, v) in learner_env {
    let allowed_vals = declared
      .and_then(|map| map.get(k))
      .ok_or_else(|| format!("{k} environment variable is not allowed here"))?;
    if !allowed_vals.contains(v) {
      let formatted = if allowed_vals.len() == 1 {
        allowed_vals[0].clone()
      } else if allowed_vals.len() == 2 {
        format!("{} or {}", allowed_vals[0], allowed_vals[1])
      } else {
        format!(
          "{}, or {}",
          allowed_vals[..allowed_vals.len() - 1].join(", "),
          allowed_vals.last().unwrap()
        )
      };
      return Err(format!("{k} can be {formatted} here"));
    }
  }
  Ok(())
}

/// The generic terminal entry point: run a pack-declared toolchain command in the sandbox. Validates
/// `command` against the spec's declared grammar (the frontend's list is UX, not enforcement),
/// assembles argv from the command's `argv` template plus validated passthrough args, scaffolds the
/// workspace, and runs through the generic invocation. `run_cargo_command` is the Rust adapter.
pub fn run_toolchain_command(
  app: &tauri::AppHandle,
  spec: &toolchain::Toolchain,
  command: &str,
  args: Option<Vec<String>>,
  learner_env: Option<std::collections::BTreeMap<String, String>>,
  working_dir: Option<String>,
  run_id: Option<&str>,
) -> Result<ToolOutput, String> {
  let ws_dir = get_workspace_dir(app)?;
  let cmd_spec = spec.command(command);
  let prog_override = cmd_spec.and_then(|c| c.program.as_deref());
  let (binary_bin, toolchain_root) = resolve_bundled_toolchain_program(app, spec, prog_override);
  let requires_bundled = spec.fulfill.as_deref() != Some("host")
    && (spec.fulfill.as_deref() == Some("bundled") || spec.bundle_dir.is_some());
  if requires_bundled && toolchain_root.is_none() {
    let bin_name = spec.binary.as_deref().unwrap_or("cargo");
    let src_info = match &spec.source_url {
      Some(url) => format!("\nSource: {url}"),
      None => String::new(),
    };
    return Err(format!(
      "The pack's toolchain ({bin_name}) is not installed.{src_info}\nTo install it, run tools/fetch-toolchain.py or download the toolchain bundle for this pack."
    ));
  }
  run_attested_toolchain_in(&app_data_base(app), toolchain::active_pack().as_deref(), &ws_dir, &binary_bin, toolchain_root, spec, command, args, learner_env, working_dir.as_deref(), run_id)
}

/// [`run_toolchain_in_id`] for a spec that came from the webview: host mode survives only if a manifest of the active
/// pack `pack_id` under `app_data_dir` declares host mode for exactly this toolchain block, and a spec that declares host mode without that is refused with the
/// terminal's message before anything is scaffolded or spawned (`toolchain::require_attested_sandbox_mode`). A
/// confined spec runs exactly as before. The terminal's `run_toolchain_command` ends here, so the tests prove its path.
#[allow(clippy::too_many_arguments)] // public entry point kept flat to preserve existing callers
pub fn run_attested_toolchain_in(
  app_data_dir: &std::path::Path,
  pack_id: Option<&str>,
  ws_dir: &std::path::Path,
  binary_bin: &std::path::Path,
  toolchain_root: Option<std::path::PathBuf>,
  spec: &toolchain::Toolchain,
  command: &str,
  args: Option<Vec<String>>,
  learner_env: Option<std::collections::BTreeMap<String, String>>,
  working_dir: Option<&str>,
  run_id: Option<&str>,
) -> Result<ToolOutput, String> {
  let spec = toolchain::require_attested_sandbox_mode(app_data_dir, pack_id, spec)?;
  run_toolchain_in_id(ws_dir, binary_bin, toolchain_root, &spec, command, args, learner_env, working_dir, run_id)
}

/// The disk guard for a command's main run. A compiled toolchain's `target/` is a build cache that is legitimately far
/// larger than a learner program's budget, and its commands (`cargo build`, `test`) declare no `disk_mb`, so those
/// stay unguarded until a pack declares one; the guard would otherwise remove the build's own artifacts. Every other
/// toolchain (the Python pack's tests, checks and tools) is guarded by the default budget.
pub(crate) fn disk_guard_for(
  spec: &toolchain::Toolchain,
  command: &str,
  ws_dir: &std::path::Path,
  limits: &sandbox::ResourceLimits,
) -> Option<sandbox::DiskGuard> {
  let declared = spec.command(command).and_then(|c| c.limits.as_ref()).and_then(|l| l.disk_mb).is_some();
  if spec.kind == "rust" && !declared {
    return None;
  }
  sandbox::DiskGuard::for_limits(ws_dir, limits)
}

/// The runner once the workspace and toolchain are resolved: validate the command against the spec,
/// scaffold, run the optional prepare step, then the command, each under its own budget. Separated
/// from the Tauri command so the compile-then-execute contract can be tested against a real toolchain.
#[allow(clippy::too_many_arguments)] // public entry point kept flat to preserve existing callers
pub fn run_toolchain_in(
  ws_dir: &std::path::Path,
  binary_bin: &std::path::Path,
  toolchain_root: Option<std::path::PathBuf>,
  spec: &toolchain::Toolchain,
  command: &str,
  args: Option<Vec<String>>,
  learner_env: Option<std::collections::BTreeMap<String, String>>,
  working_dir: Option<&str>,
) -> Result<ToolOutput, String> {
  run_toolchain_in_id(ws_dir, binary_bin, toolchain_root, spec, command, args, learner_env, working_dir, None)
}

/// `run_toolchain_in` for a run the learner can stop: with a `run_id` (the terminal tab's), `interactive_stop` for that
/// id interrupts the command's main run, and the output says it was stopped.
#[allow(clippy::too_many_arguments)] // public entry point kept flat to preserve existing callers
pub fn run_toolchain_in_id(
  ws_dir: &std::path::Path,
  binary_bin: &std::path::Path,
  toolchain_root: Option<std::path::PathBuf>,
  spec: &toolchain::Toolchain,
  command: &str,
  args: Option<Vec<String>>,
  learner_env: Option<std::collections::BTreeMap<String, String>>,
  working_dir: Option<&str>,
  run_id: Option<&str>,
) -> Result<ToolOutput, String> {
  let work_dir = resolve_working_dir(ws_dir, working_dir)?;
  let (argv, limits, prepared, effective_env) =
    match prepare_toolchain_run(ws_dir, binary_bin, toolchain_root.clone(), spec, command, args, learner_env.as_ref(), working_dir)? {
      PreparedRun::Ready { argv, limits, prepared, env } => (argv, limits, prepared, env),
      PreparedRun::Failed(out) => return Ok(out),
    };
  let loopback = spec.command(command).map(|c| c.loopback).unwrap_or(false);
  let mut cmd = toolchain_sandbox_invocation_net(ws_dir, binary_bin, toolchain_root.as_deref(), spec, &argv, &limits, Some(&effective_env), Some(&work_dir), loopback);
  // Work the learner does not wait on (the code map's index after a save) runs behind their tests and the editor.
  if spec.command(command).map(|c| c.priority) == Some(toolchain::CommandPriority::Background) {
    sandbox::run_at_background_priority(&mut cmd);
  }
  // A command whose output is data (the code map's JSON: a long first session of the edit log runs past 50 KB on a
  // course workspace) may keep more, as its pack declares; a cut answer would not parse at all.
  let max_output = toolchain::CommandLimits::output_bytes_from_declared(spec.command(command).and_then(|c| c.limits.as_ref()), MAX_OUTPUT_BYTES);
  // The run's disk budget, as on the interactive path: created before the run (it records the start time) and consulted
  // after it. `python -m unittest` ran with no budget at all (a test run wrote a 2 GB file and kept it).
  let guard = disk_guard_for(spec, command, ws_dir, &limits);
  let mut out = sandbox::run_sandboxed_command_stoppable(cmd, &limits, max_output, run_id)?;
  if cfg!(windows) && spec.kind == "rust" && !out.success {
    if let Some(note) = toolchain::msvc::missing_linker_note(&out.stderr, linker_tools(spec).is_some()) {
      out.stderr.push_str(&note);
    }
  }
  if let Some(reclaimed) = guard.as_ref().and_then(|g| g.reclaim()) {
    out.stderr.push_str(&reclaimed.notice(guard.as_ref().map(|g| g.budget_mb()).unwrap_or(0)));
  }
  Ok(match prepared {
    Some(p) => ToolOutput {
      stdout: format!("{}{}", p.stdout, out.stdout),
      stderr: format!("{}{}", p.stderr, out.stderr),
      ..out
    },
    None => out,
  })
}

/// A successful prepare step's output, minus what the command prints again itself. `cargo test --no-run`
/// lists every test program (`Executable ...`) and ends on `Finished`; the real `cargo test` then lists
/// them again (`Running ...`), so the terminal showed the list twice. The `Compiling` lines stay: they
/// are the only place the compile is visible. A failed prepare step is never condensed (see the caller).
pub fn condense_prepare_output(out: ToolOutput) -> ToolOutput {
  let keep = |text: &str| -> String {
    text.split_inclusive('\n')
      .filter(|l| {
        let t = l.trim_start();
        !(t.starts_with("Executable ") || t.starts_with("Finished "))
      })
      .collect()
  };
  ToolOutput { stdout: keep(&out.stdout), stderr: keep(&out.stderr), ..out }
}

#[allow(clippy::too_many_arguments)] // public prepare-step entry point kept flat to preserve existing callers
pub fn run_toolchain_prepare_step(
  prep: &toolchain::PrepareStep,
  flag_args: &[String],
  toolchain_root: Option<&std::path::Path>,
  vendor: Option<&std::path::Path>,
  ws_dir: &std::path::Path,
  binary_bin: &std::path::Path,
  spec: &toolchain::Toolchain,
  learner_env: Option<&std::collections::BTreeMap<String, String>>,
  work_dir: &std::path::Path,
) -> Result<ToolOutput, String> {
  let prep_limits = toolchain::CommandLimits::resource_limits_for(spec, prep.limits.as_ref());
  let mut raw_prep_argv = prep.argv.clone();
  raw_prep_argv.extend(flag_args.iter().cloned());
  let prep_argv: Vec<String> = raw_prep_argv
    .into_iter()
    .filter_map(|arg| resolve_placeholders(arg.as_str(), toolchain_root, vendor, ws_dir))
    .collect();
  let cmd = toolchain_sandbox_invocation_with_cwd(
    ws_dir, binary_bin, toolchain_root, spec, &prep_argv, &prep_limits, learner_env, Some(work_dir),
  );
  sandbox::run_sandboxed_command_with(cmd, &prep_limits, MAX_OUTPUT_BYTES)
}

/// `cargo install` always installs into the workspace's own tools folder, never a toolchain or home
/// directory: the sandbox only lets the learner write inside the workspace, and a tool installed there
/// stays the learner's. The crate itself resolves through a source replacement to the vendored sources,
/// offline, exactly as `cargo install <crate>` resolves from crates.io anywhere else.
/// A `--path` into the vendor folder would not do: cargo would search that folder's parents for a
/// workspace, and what it finds depends on where the app is installed.
///
/// The replacement is passed on the command line, not left to the workspace's `.cargo/config.toml`:
/// when it installs a crate from a registry, cargo reads configuration rooted at `CARGO_HOME`, never at
/// the directory it runs in, so the workspace file `cargo build` finds is invisible to `cargo install`.
/// (A config file placed inside the toolchain's own `CARGO_HOME` would also do, but nothing in a fresh
/// download writes one, which is how the test passed on a hand-prepared Linux bundle and failed on a Mac.)
pub fn adjust_install_argv(argv: &mut Vec<String>, ws_dir: &std::path::Path, vendor: Option<&std::path::Path>) {
  if !argv.contains(&"--root".to_string()) {
    argv.extend(["--root".into(), ws_dir.join(".journeyman/tools").to_string_lossy().into()]);
  }
  if let Some(v) = vendor.filter(|_| !argv.iter().any(|a| a == "--config" || a.starts_with("--config="))) {
    argv.extend([
      "--config".into(), "source.crates-io.replace-with=\"vendored-sources\"".into(),
      "--config".into(), format!("source.vendored-sources.directory={}", toml_string(&v.to_string_lossy())),
    ]);
  }
}

/// A TOML string value for a path: literal (`'...'`, no escapes, so Windows backslashes survive) unless
/// the text itself holds a quote, then a basic string with `\` and `"` escaped.
pub(crate) fn toml_string(s: &str) -> String {
  if !s.contains('\'') {
    format!("'{s}'")
  } else {
    format!("\"{}\"", s.replace('\\', "\\\\").replace('"', "\\\""))
  }
}

fn log_toolchain_provider(
  spec: &toolchain::Toolchain,
  command: &str,
  toolchain_root: Option<&std::path::Path>,
  binary_bin: &std::path::Path,
) {
  // Name the provider each run resolves, so #34 is observable: a bundled root means the PACK's
  // toolchain served the command; `host PATH` means it fell back to whatever cargo the machine has
  // (a packaged app with no toolchain placed in its writable cache). This is the line to read when
  // confirming a packaged build uses the pinned pack toolchain rather than the host's.
  match &toolchain_root {
    Some(root) => log::info!("toolchain[{}]: {} from bundle {}", spec.id.as_deref().unwrap_or("?"), command, root.display()),
    None => log::info!("toolchain[{}]: {} from host PATH ({})", spec.id.as_deref().unwrap_or("?"), command, binary_bin.display()),
  }
}

/// Everything before execution, shared by the ordinary runner and interactive sessions.
#[allow(clippy::too_many_arguments)] // public preparation entry point kept flat to preserve existing callers
pub fn prepare_toolchain_run(
  ws_dir: &std::path::Path,
  binary_bin: &std::path::Path,
  toolchain_root: Option<std::path::PathBuf>,
  spec: &toolchain::Toolchain,
  command: &str,
  args: Option<Vec<String>>,
  learner_env: Option<&std::collections::BTreeMap<String, String>>,
  working_dir: Option<&str>,
) -> Result<PreparedRun, String> {
  let work_dir = resolve_working_dir(ws_dir, working_dir)?;
  if let Some(lenv) = learner_env {
    validate_learner_env(spec, lenv)?;
  }
  let mut effective_env = learner_env.cloned().unwrap_or_default();
  if command == "install" && !effective_env.contains_key("CARGO_TARGET_DIR") {
    // `cargo install` compiles temporary build artifacts before placing binaries into `.journeyman/tools/bin`.
    // Setting `CARGO_TARGET_DIR` inside `.journeyman/` for `cargo install` keeps scratch artifacts out of target/.
    effective_env.insert("CARGO_TARGET_DIR".into(), ws_dir.join(".journeyman/tools/target").to_string_lossy().to_string());
  }
  let mut synthetic_spec = None;
  let cmd_spec = spec.resolve_command(command, ws_dir, &mut synthetic_spec)?;
  let (raw_argv, flag_args) = assemble_toolchain_parts(cmd_spec, args)?;
  let vendor = vendor_beside(toolchain_root.as_deref());
  // The command's own environment: the pack's, so it is set after the learner's and wins over it.
  for (k, v) in &cmd_spec.env {
    if let Some(val) = resolve_placeholders(v, toolchain_root.as_deref(), vendor.as_deref(), ws_dir) {
      effective_env.insert(k.clone(), val);
    }
  }
  let mut argv: Vec<String> = raw_argv
    .into_iter()
    .filter_map(|arg| resolve_placeholders(&arg, toolchain_root.as_deref(), vendor.as_deref(), ws_dir))
    .collect();
  if command == "install" {
    adjust_install_argv(&mut argv, ws_dir, vendor.as_deref());
  }
  let ws_dir = ws_dir.to_path_buf();
  let binary_bin = binary_bin.to_path_buf();
  log_toolchain_provider(spec, command, toolchain_root.as_deref(), &binary_bin);
  scaffold_workspace(spec, &ws_dir, toolchain_root.as_deref())?;
  // Compile-then-execute: the prepare step runs first under its own budget. If it fails, its output
  // is the answer (a compile error); if it succeeds, its output (the `Compiling` lines) is kept in
  // front of the command's own, so the terminal reads exactly as one `cargo run` would.
  let mut prepared: Option<ToolOutput> = None;
  let prepare = cmd_spec
    .prepare
    .as_ref()
    .filter(|p| !p.skip_with_flags.iter().any(|f| flag_args.contains(f)));
  if let Some(prep) = prepare {
    let out = run_toolchain_prepare_step(prep, &flag_args, toolchain_root.as_deref(), vendor.as_deref(), &ws_dir, &binary_bin, spec, Some(&effective_env), &work_dir)?;
    if !out.success {
      return Ok(PreparedRun::Failed(out));
    }
    prepared = Some(condense_prepare_output(out));
  }
  // The command's declared budget (clamped to the shell's ceilings), else the tight default.
  let limits = toolchain::CommandLimits::resource_limits_for(spec, cmd_spec.limits.as_ref());
  Ok(PreparedRun::Ready { argv, limits, prepared, env: effective_env })
}

/// The terminal's cargo entry point — now the Rust ADAPTER over the generic `run_toolchain_command`.
/// It builds the Rust `Toolchain` spec and delegates; command validation, argv assembly, workspace
/// scaffold, and sandbox invocation all happen in the generic runner. Behavior is unchanged:
/// `check`/`build`/`run`/`test`/`add` with `run`/`test` opting into `--` passthrough. Stage 3 wires
/// the frontend to call the toolchain by the active pack's declaration; Stage 4 moves this spec into
/// the rust-book pack so the shell no longer names Rust at all.
#[tauri::command(async)]
pub fn run_cargo_command(
  app: tauri::AppHandle,
  subcommand: String,
  args: Option<Vec<String>>,
  learner_env: Option<std::collections::BTreeMap<String, String>>,
  working_dir: Option<String>,
  run_id: Option<String>,
) -> Result<ToolOutput, String> {
  // The frontend's command list is UX, not enforcement — the boundary is `run_toolchain_command`,
  // which rejects any subcommand the spec does not declare (the same set as the old ALLOWED list).
  let out = run_toolchain_command(&app, &rust_toolchain_spec(), &subcommand, args, learner_env, working_dir, run_id.as_deref());
  if let Some(o) = out.as_ref().ok().filter(|o| !o.stopped) {
    crate::ledger::observed::observe(&subcommand, o.success); // the ledger's compile evidence, as the backend saw it
  }
  out
}

/// The generic terminal bridge: run a command against the PACK's declared toolchain. The frontend
/// passes `manifest.toolchain` (a pack that declares a full compile loop — bundled Python, a
/// relocated Rust). Command validation, argv assembly, scaffold, and the sandbox invocation all
/// live in the shared `run_toolchain_command`; `run_cargo_command` is the same path with the
/// built-in Rust spec, for the not-yet-relocated rust-book pack.
#[tauri::command(async)]
pub fn run_toolchain(
  app: tauri::AppHandle,
  toolchain: toolchain::Toolchain,
  command: String,
  args: Option<Vec<String>>,
  learner_env: Option<std::collections::BTreeMap<String, String>>,
  working_dir: Option<String>,
  run_id: Option<String>,
) -> Result<ToolOutput, String> {
  // A refused spec (host mode declared, not attested) never runs, so what this says of it is never recorded.
  let host = toolchain::require_attested_sandbox_mode(&app_data_base(&app), toolchain::active_pack().as_deref(), &toolchain).is_ok_and(|s| s.host_mode());
  let out = run_toolchain_command(&app, &toolchain, &command, args, learner_env, working_dir, run_id.as_deref());
  if let Some(o) = out.as_ref().ok().filter(|o| !o.stopped) {
    crate::ledger::observed::observe_in_mode(&command, o.success, host); // the ledger's compile evidence, as the backend saw it
  }
  out
}

/// Assemble a sandboxed toolchain invocation from a spec — env, read-only binds, sandbox wrap. The
/// generic core `cargo_sandbox_invocation` now delegates to. `${root}`/`${vendor}` env entries and
/// binds self-skip when unresolved, so a host-cargo run drops the bundled-only vars exactly as
/// before. `PATH` (prepend the toolchain's bin) and `TMPDIR` (the workspace is the only writable
/// mount) are universal to any bundled toolchain, so the runner sets them rather than the spec.
pub fn toolchain_sandbox_invocation(
  ws_dir: &std::path::Path,
  binary_bin: &std::path::Path,
  toolchain_root: Option<&std::path::Path>,
  spec: &toolchain::Toolchain,
  argv: &[String],
) -> std::process::Command {
  toolchain_sandbox_invocation_with(ws_dir, binary_bin, toolchain_root, spec, argv, &sandbox::ResourceLimits::default(), None)
}

fn resolve_spec_extra_ro(
  toolchain_root: Option<&std::path::Path>,
  vendor: Option<&std::path::Path>,
  spec: &toolchain::Toolchain,
  ws_dir: &std::path::Path,
) -> Vec<std::path::PathBuf> {
  // Extra read-only binds: the toolchain root (its binaries live outside the workspace), plus each
  // resolvable spec bind that exists on disk (rust: the vendored sources). Same set, same order as
  // `SandboxProfile::detect` computes — the debug_assert below keeps them honest.
  let mut extra_ro: Vec<std::path::PathBuf> = Vec::new();
  if let Some(root) = toolchain_root {
    let canon_root = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
    if canon_root.exists() {
      extra_ro.push(canon_root);
    }
  }
  if let Some(run) = &spec.run {
    for bind in &run.ro_binds {
      // Only the toolchain's own root or vendored sources (and paths under them) are ever mounted.
      if !toolchain::ro_bind_allowed(bind) {
        continue;
      }
      if let Some(p) = resolve_placeholders(bind, toolchain_root, vendor, ws_dir) {
        let pb = std::path::PathBuf::from(p);
        let canon_pb = std::fs::canonicalize(&pb).unwrap_or(pb);
        if canon_pb.exists() {
          extra_ro.push(canon_pb);
        }
      }
    }
  }
  // A Rust toolchain on Windows may also need the machine's own Rust folders (a learner's rustup install); the
  // Windows cage grants nothing it is not given, so they are passed for Rust only, never for a Python pack.
  #[cfg(windows)]
  if spec.kind == "rust" {
    for key in ["CARGO_HOME", "RUSTUP_HOME"] {
      if let Some(v) = std::env::var_os(key).map(std::path::PathBuf::from).filter(|p| p.is_dir()) {
        extra_ro.push(v);
      }
    }
  }
  extra_ro
}

/// The Microsoft linker and libraries a caged Rust build on Windows is given; `None` for every other pack and OS, and for
/// a Windows machine without Build Tools.
fn linker_tools(spec: &Toolchain) -> Option<&'static toolchain::msvc::MsvcTools> {
  if cfg!(windows) && spec.kind == "rust" { toolchain::msvc::host_tools() } else { None }
}

/// The directories a sandboxed run's `PATH` gets after the toolchain's own `bin`: the store build's Command Line Tools,
/// and on Windows a Rust build's linker.
pub(crate) fn sandbox_path_dirs(spec: &Toolchain) -> Vec<std::path::PathBuf> {
  let mut dirs = crate::flavor::sandboxed_path_dirs();
  dirs.extend(linker_tools(spec).map(|t| t.path_dirs()).unwrap_or_default());
  dirs
}

/// As [`toolchain_sandbox_invocation`], with the budget the cage enforces (Windows reads it from the
/// wrapper's arguments; Unix applies it as rlimits when the command runs).
#[allow(clippy::too_many_arguments)] // public sandbox invocation entry point kept flat to preserve existing callers
pub fn toolchain_sandbox_invocation_with_cwd(
  ws_dir: &std::path::Path,
  binary_bin: &std::path::Path,
  toolchain_root: Option<&std::path::Path>,
  spec: &Toolchain,
  argv: &[String],
  limits: &sandbox::ResourceLimits,
  learner_env: Option<&std::collections::BTreeMap<String, String>>,
  work_dir: Option<&std::path::Path>,
) -> std::process::Command {
  toolchain_sandbox_invocation_net(ws_dir, binary_bin, toolchain_root, spec, argv, limits, learner_env, work_dir, false)
}

/// As [`toolchain_sandbox_invocation_with_cwd`], for a command that may use the learner's loopback ports
/// (its spec's `loopback`): the one place that decision reaches the sandbox.
#[allow(clippy::too_many_arguments)]
pub fn toolchain_sandbox_invocation_net(
  ws_dir: &std::path::Path,
  binary_bin: &std::path::Path,
  toolchain_root: Option<&std::path::Path>,
  spec: &Toolchain,
  argv: &[String],
  limits: &sandbox::ResourceLimits,
  learner_env: Option<&std::collections::BTreeMap<String, String>>,
  work_dir: Option<&std::path::Path>,
  loopback: bool,
) -> std::process::Command {
  let vendor = vendor_beside(toolchain_root);
  let mut envs: Vec<(String, String)> = Vec::new();

  if let Some(run) = &spec.run {
    for (k, v) in &run.env {
      if let Some(val) = resolve_placeholders(v, toolchain_root, vendor.as_deref(), ws_dir) {
        envs.push((k.clone(), val));
      }
    }
  }

  if let Some(lenv) = learner_env {
    for (k, v) in lenv {
      if let Some(existing) = envs.iter_mut().find(|(ek, _)| ek == k) {
        existing.1 = v.clone();
      } else {
        envs.push((k.clone(), v.clone()));
      }
    }
  }

  // The Mac App Store build runs inside the App Sandbox, where the `/usr/bin` developer shims
  // (`cc`, `python3`) refuse to run: name the Command Line Tools' clang as the linker and set
  // `SDKROOT`, overriding anything the spec said, because no other linker works there.
  if crate::flavor::APP_SANDBOXED {
    for (k, v) in crate::flavor::app_sandbox_toolchain_env(std::path::Path::new(crate::flavor::CLT_ROOT)) {
      envs.retain(|(ek, _)| ek != &k);
      envs.push((k, v));
    }
  }

  let extra_ro = resolve_spec_extra_ro(toolchain_root, vendor.as_deref(), spec, ws_dir);
  // A Rust build on Windows cannot ask Windows where the C++ linker is from inside the cage (see `toolchain::msvc`), so
  // the app names it: its folder on `PATH`, and `LIB`/`INCLUDE` unless the spec or the learner already set them.
  if let Some(tools) = linker_tools(spec) {
    for (k, v) in tools.env() {
      if !envs.iter().any(|(ek, _)| ek.eq_ignore_ascii_case(&k)) {
        envs.push((k, v));
      }
    }
  }
  envs.push(("PATH".into(), build_sandbox_path_with(ws_dir, toolchain_root, &sandbox_path_dirs(spec))));

  // The workspace is the only writable mount, so the toolchain's scratch goes inside it, in the app's own hidden
  // folder: pointed at the workspace root, every temporary folder a program or a test made appeared in the learner's
  // file tree (Python reads TMPDIR before TEMP, even on Windows; one run on 2026-10-15 left eighty `tmp...` folders).
  // Made by the app, which no sandbox confines, so never through a link a program left at `.journeyman` or its `tmp`.
  let tmp_dir = crate::workspace::plumbing_dir(ws_dir, ".journeyman/tmp").unwrap_or_else(|e| {
    log::warn!("sandbox: the scratch folder could not be made safely ({e})");
    ws_dir.join(".journeyman").join("tmp")
  });
  envs.push(("TMPDIR".into(), tmp_dir.to_string_lossy().to_string()));
  envs.push(("PWD".into(), work_dir.unwrap_or(ws_dir).to_string_lossy().to_string()));

  // The profile is what decides the read-only binds, so the code that RUNS the sandbox and the
  // code that DESCRIBES it cannot disagree — the failure mode behind the capability-tiering bug.
  // A disagreement is logged and the spec's narrower set is mounted: it once took the form of another pack's
  // vendored sources beside this toolchain, and as an assert it aborted the app on the first command.
  let profile = sandbox::SandboxProfile::detect(toolchain_root);
  if profile.extra_ro_paths != extra_ro {
    log::warn!("sandbox: profile and spec disagree on ro binds ({:?} vs {:?}); mounting the spec's", profile.extra_ro_paths, extra_ro);
  }
  // The one branch on the pack's sandbox mode. Host mode is only ever on a spec `require_attested_sandbox_mode` kept
  // (the Tauri entry points run every webview spec through it, and refuse one it does not); a confined spec takes the
  // unchanged path.
  if spec.host_mode() {
    return sandbox::wrap_host_mode_command_in(binary_bin, argv, ws_dir, &envs, work_dir);
  }
  sandbox::wrap_sandboxed_command_in(binary_bin, argv, ws_dir, &envs, &extra_ro, limits, loopback, work_dir)
}

/// As [`toolchain_sandbox_invocation`], with the budget the cage enforces (Windows reads it from the
/// wrapper's arguments; Unix applies it as rlimits when the command runs).
pub fn toolchain_sandbox_invocation_with(
  ws_dir: &std::path::Path,
  binary_bin: &std::path::Path,
  toolchain_root: Option<&std::path::Path>,
  spec: &Toolchain,
  argv: &[String],
  limits: &sandbox::ResourceLimits,
  learner_env: Option<&std::collections::BTreeMap<String, String>>,
) -> std::process::Command {
  toolchain_sandbox_invocation_with_cwd(ws_dir, binary_bin, toolchain_root, spec, argv, limits, learner_env, None)
}

/// The ONE place a learner cargo invocation is assembled — env, read-only binds, sandbox wrap.
/// Shared by `run_cargo_command`, serve mode, and the `learner_loop` verification example, so
/// what the gate proves is exactly what the app runs; a second assembly would drift into
/// proving nothing. Now a thin wrapper over the generic `toolchain_sandbox_invocation` with the
/// Rust spec, so the gate proves the generic assembly the terminal actually uses.
pub fn cargo_sandbox_invocation(
  ws_dir: &std::path::Path,
  cargo_bin: &std::path::Path,
  toolchain_root: Option<&std::path::Path>,
  argv: &[String],
) -> std::process::Command {
  cargo_invocation_net(ws_dir, cargo_bin, toolchain_root, argv, false)
}

/// As [`cargo_sandbox_invocation`], for serve mode: the same assembly with the learner's loopback allowance, so the
/// server `cargo run` starts may bind and accept on loopback and a port of `sandbox::LOOPBACK_PORTS`, and connect only
/// there. On Linux's default (Landlock) path that is IP stream sockets confined by the Landlock ruleset to those ports,
/// with `bind`, `listen` and `connect` decided by the supervisor (loopback only); on a kernel without Landlock ABI 4 the
/// wrap gives no sockets at all, which is why `serve::start` refuses serve there first. Bubblewrap's private network
/// namespace and macOS's profile need no flag (their network rules hold for every run), and Windows refuses serve.
/// The app's `serve_workspace` and the `learner_loop` gate both reach it through `serve::start_cargo`, so what the gate
/// proves is what the app runs. Every ordinary cargo command stays on [`cargo_sandbox_invocation`], with no sockets.
pub fn cargo_serve_invocation(
  ws_dir: &std::path::Path,
  cargo_bin: &std::path::Path,
  toolchain_root: Option<&std::path::Path>,
  argv: &[String],
) -> std::process::Command {
  cargo_invocation_net(ws_dir, cargo_bin, toolchain_root, argv, true)
}

fn cargo_invocation_net(
  ws_dir: &std::path::Path,
  cargo_bin: &std::path::Path,
  toolchain_root: Option<&std::path::Path>,
  argv: &[String],
  loopback: bool,
) -> std::process::Command {
  let limits = sandbox::ResourceLimits::default();
  toolchain_sandbox_invocation_net(ws_dir, cargo_bin, toolchain_root, &rust_toolchain_spec(), argv, &limits, None, None, loopback)
}

