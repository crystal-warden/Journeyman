//! Debugger session lifecycle management.

use std::path::PathBuf;
#[cfg(target_os = "macos")]
use std::path::Path;
use super::types::*;

/// Find the location of `lldb-dap` on macOS using `xcrun -f lldb-dap` or standard CLT paths.
pub fn find_lldb_dap() -> Option<PathBuf> {
  if !cfg!(target_os = "macos") {
    return None;
  }
  let standard = PathBuf::from("/Library/Developer/CommandLineTools/usr/bin/lldb-dap");
  if standard.exists() {
    return Some(standard);
  }
  if let Ok(output) = std::process::Command::new("xcrun")
    .arg("-f")
    .arg("lldb-dap")
    .output()
  {
    if output.status.success() {
      let path_str = String::from_utf8_lossy(&output.stdout).trim().to_string();
      let p = PathBuf::from(&path_str);
      if p.exists() {
        return Some(p);
      }
    }
  }
  None
}

/// Find the jm_sandbox_launch executable built alongside the running binary.
pub fn find_sandbox_launcher() -> Option<PathBuf> {
  let exe = std::env::current_exe().ok()?;
  let mut dir = exe.parent()?.to_path_buf();
  for _ in 0..4 {
    let candidate = dir.join("jm_sandbox_launch");
    if candidate.exists() {
      return Some(candidate);
    }
    dir = dir.parent()?.to_path_buf();
  }
  None
}

#[cfg(target_os = "macos")]
pub(crate) struct ActiveDebugSession {
  pub child: std::process::Child,
  pub stdin_tx: std::sync::mpsc::Sender<serde_json::Value>,
  pub pending_requests: std::sync::Arc<
    std::sync::Mutex<
      std::collections::HashMap<i64, std::sync::mpsc::Sender<serde_json::Value>>,
    >,
  >,
  pub seq_counter: std::sync::atomic::AtomicI64,
}

#[cfg(target_os = "macos")]
static SESSION_MUTEX: std::sync::OnceLock<
  std::sync::Arc<std::sync::Mutex<Option<ActiveDebugSession>>>,
> = std::sync::OnceLock::new();

#[cfg(target_os = "macos")]
pub(crate) fn get_session_store() -> &'static std::sync::Arc<std::sync::Mutex<Option<ActiveDebugSession>>> {
  SESSION_MUTEX.get_or_init(|| std::sync::Arc::new(std::sync::Mutex::new(None)))
}

#[tauri::command]
pub fn check_debugger_available() -> Result<DebuggerInfo, String> {
  if !cfg!(target_os = "macos") {
    return Ok(DebuggerInfo {
      available: false,
      lldb_dap_path: None,
      message: Some("Debugging is currently supported on macOS only.".into()),
    });
  }

  if let Some(path) = find_lldb_dap() {
    Ok(DebuggerInfo {
      available: true,
      lldb_dap_path: Some(path.to_string_lossy().to_string()),
      message: None,
    })
  } else {
    Ok(DebuggerInfo {
      available: false,
      lldb_dap_path: None,
      message: Some(
        "Xcode Command Line Tools are required for debugging. Install them by running `xcode-select --install` in your terminal.".into()
      ),
    })
  }
}

#[cfg(target_os = "macos")]
fn find_existing_standalone_binary(ws_path: &Path) -> Option<PathBuf> {
  let candidates = [
    ws_path.join("projects/hello_world/main"),
    ws_path.join("main"),
  ];
  for cand in &candidates {
    if cand.exists() {
      return Some(cand.clone());
    }
  }
  if let Ok(entries) = std::fs::read_dir(ws_path) {
    for entry in entries.flatten() {
      let path = entry.path();
      if path.is_dir() {
        let main_in_dir = path.join("main");
        if main_in_dir.exists() {
          return Some(main_in_dir);
        }
      }
    }
  }
  None
}

/// Build the program to debug the way the terminal builds it: the pack's bundled cargo, inside the sandbox. A bare
/// `cargo build` on the host ran the project's build scripts (its own `build.rs` and its dependencies') with the
/// app's full file and network access before the sandboxed launcher ever started, and needed a cargo on PATH.
#[cfg(target_os = "macos")]
fn build_and_resolve_cargo_binary(
  app: &tauri::AppHandle,
  ws_path: &Path,
  package: Option<&str>,
  bin_name: Option<&str>,
) -> Result<PathBuf, String> {
  let target_bin_name = bin_name.or(package).unwrap_or("receive");
  let target_binary = ws_path.join("target").join("debug").join(target_bin_name);

  let mut args = Vec::new();
  if let Some(p) = package {
    args.extend(["-p".to_string(), p.to_string()]);
  }
  if let Some(b) = bin_name {
    args.extend(["--bin".to_string(), b.to_string()]);
  }
  let spec = crate::toolchain::native_spec::rust_toolchain_spec();
  let (cargo_bin, toolchain_root) = crate::toolchain::resolve_bundled_toolchain_program(app, &spec, None);
  if toolchain_root.is_none() {
    return Err("The pack's Rust toolchain is not installed, so the program cannot be built for debugging.".into());
  }
  let out = crate::execution::runner::run_toolchain_in(ws_path, &cargo_bin, toolchain_root, &spec, "build", Some(args), None, None)?;
  if !out.success {
    return Err(format!("The build failed, so there is nothing to debug yet.\n{}", out.stderr.trim_end()));
  }
  if !target_binary.exists() {
    return Err(format!("The build succeeded but {} was not found.", target_binary.display()));
  }
  Ok(target_binary)
}

#[cfg(target_os = "macos")]
fn resolve_debug_target_binary(
  app: &tauri::AppHandle,
  ws_path: &Path,
  package: Option<&str>,
  bin_name: Option<&str>,
) -> Result<PathBuf, String> {
  if bin_name.is_none() && package.is_none() {
    if let Some(cand) = find_existing_standalone_binary(ws_path) {
      return Ok(cand);
    }
  }

  if ws_path.join("Cargo.toml").exists() {
    return build_and_resolve_cargo_binary(app, ws_path, package, bin_name);
  }

  Err(format!("No executable binary found in workspace {:?}", ws_path))
}

#[cfg(target_os = "macos")]
fn spawn_dap_stdin_writer(
  mut child_stdin: std::process::ChildStdin,
  stdin_rx: std::sync::mpsc::Receiver<serde_json::Value>,
) {
  use std::io::Write;
  std::thread::spawn(move || {
    while let Ok(msg) = stdin_rx.recv() {
      let body = serde_json::to_string(&msg).unwrap_or_default();
      let payload = format!("Content-Length: {}\r\n\r\n{}", body.len(), body);
      if child_stdin.write_all(payload.as_bytes()).is_err() {
        break;
      }
      let _ = child_stdin.flush();
    }
  });
}

#[cfg(target_os = "macos")]
fn handle_dap_initialized(
  stdin_tx: &std::sync::mpsc::Sender<serde_json::Value>,
  seq_counter: &std::sync::atomic::AtomicI64,
  breakpoints: &[FileBreakpoints],
  ws_path: &Path,
) {
  let mut req_seq = seq_counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
  for bp in breakpoints {
    let bps_json: Vec<serde_json::Value> =
      bp.lines.iter().map(|l| serde_json::json!({ "line": l })).collect();
    // The path comes from the webview: only a file in the session's workspace is handed to lldb-dap.
    let abs_path = match super::commands::breakpoint_source(ws_path, &bp.path) {
      Ok(path) => path,
      Err(e) => {
        log::warn!("debugger: {e}; that breakpoint is not set");
        continue;
      }
    };
    let file_name = abs_path
      .file_name()
      .map(|n| n.to_string_lossy().to_string())
      .unwrap_or_else(|| "main.rs".to_string());

    let set_bp_req = serde_json::json!({
      "seq": req_seq,
      "type": "request",
      "command": "setBreakpoints",
      "arguments": {
        "source": {
          "name": file_name,
          "path": abs_path.to_string_lossy().to_string()
        },
        "breakpoints": bps_json
      }
    });
    req_seq = seq_counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let _ = stdin_tx.send(set_bp_req);
  }

  let config_req = serde_json::json!({
    "seq": req_seq,
    "type": "request",
    "command": "configurationDone",
    "arguments": {}
  });
  let _ = stdin_tx.send(config_req);
}

#[cfg(target_os = "macos")]
fn handle_dap_stopped(
  app: &tauri::AppHandle,
  msg: &serde_json::Value,
  stdin_tx: &std::sync::mpsc::Sender<serde_json::Value>,
  seq_counter: &std::sync::atomic::AtomicI64,
) {
  use tauri::Emitter;
  let body = msg.get("body").cloned().unwrap_or_default();
  let reason = body.get("reason").and_then(|v| v.as_str()).unwrap_or("").to_string();
  let thread_id = body.get("threadId").and_then(|v| v.as_i64()).unwrap_or(1);
  let description = body.get("description").and_then(|v| v.as_str()).map(|s| s.to_string());

  if reason == "entry" {
    let next_seq = seq_counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let req = serde_json::json!({
      "seq": next_seq,
      "type": "request",
      "command": "continue",
      "arguments": { "threadId": thread_id }
    });
    let _ = stdin_tx.send(req);
  } else {
    let _ = app.emit(
      "debug-stopped",
      DebugStoppedPayload { thread_id, reason, description },
    );
  }
}

#[cfg(target_os = "macos")]
fn handle_dap_output(app: &tauri::AppHandle, msg: &serde_json::Value) {
  use tauri::Emitter;
  let body = msg.get("body").cloned().unwrap_or_default();
  let category = body.get("category").and_then(|v| v.as_str()).unwrap_or("console").to_string();
  let text = body.get("output").and_then(|v| v.as_str()).unwrap_or("").to_string();
  let _ = app.emit("debug-output", DebugOutputPayload { category, text });
}

#[cfg(target_os = "macos")]
fn handle_dap_exited(app: &tauri::AppHandle, msg: &serde_json::Value) {
  use tauri::Emitter;
  let exit_code = msg.get("body").and_then(|b| b.get("exitCode")).and_then(|v| v.as_i64()).unwrap_or(0);
  let _ = app.emit("debug-exited", serde_json::json!({ "exitCode": exit_code }));
}

#[cfg(target_os = "macos")]
fn handle_dap_event(
  app: &tauri::AppHandle,
  event_name: &str,
  msg: &serde_json::Value,
  stdin_tx: &std::sync::mpsc::Sender<serde_json::Value>,
  seq_counter: &std::sync::atomic::AtomicI64,
  breakpoints: &[FileBreakpoints],
  ws_path: &Path,
) {
  use tauri::Emitter;
  match event_name {
    "initialized" => handle_dap_initialized(stdin_tx, seq_counter, breakpoints, ws_path),
    "stopped" => handle_dap_stopped(app, msg, stdin_tx, seq_counter),
    "output" => handle_dap_output(app, msg),
    "terminated" => { let _ = app.emit("debug-terminated", serde_json::json!({})); }
    "exited" => handle_dap_exited(app, msg),
    _ => {}
  }
}

#[cfg(target_os = "macos")]
fn process_dap_message(
  app: &tauri::AppHandle,
  msg: &serde_json::Value,
  pending_requests: &std::sync::Arc<
    std::sync::Mutex<
      std::collections::HashMap<i64, std::sync::mpsc::Sender<serde_json::Value>>,
    >,
  >,
  stdin_tx: &std::sync::mpsc::Sender<serde_json::Value>,
  seq_counter: &std::sync::atomic::AtomicI64,
  breakpoints: &[FileBreakpoints],
  ws_path: &Path,
) {
  let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
  if msg_type == "response" {
    if let Some(req_seq) = msg.get("request_seq").and_then(|v| v.as_i64()) {
      if let Some(sender) = pending_requests.lock().unwrap().remove(&req_seq) {
        let _ = sender.send(msg.clone());
      }
    }
  } else if msg_type == "event" {
    let event_name = msg.get("event").and_then(|v| v.as_str()).unwrap_or("");
    handle_dap_event(app, event_name, msg, stdin_tx, seq_counter, breakpoints, ws_path);
  }
}

#[cfg(target_os = "macos")]
fn spawn_dap_stdout_reader(
  app: tauri::AppHandle,
  mut child_stdout: std::process::ChildStdout,
  pending_requests: std::sync::Arc<
    std::sync::Mutex<
      std::collections::HashMap<i64, std::sync::mpsc::Sender<serde_json::Value>>,
    >,
  >,
  stdin_tx: std::sync::mpsc::Sender<serde_json::Value>,
  breakpoints: Vec<FileBreakpoints>,
  ws_path: PathBuf,
) {
  use std::io::Read;
  let seq_counter = std::sync::Arc::new(std::sync::atomic::AtomicI64::new(1000));
  std::thread::spawn(move || {
    let mut framer = super::dap::DapFramer::new();
    let mut buf = [0u8; 4096];
    loop {
      match child_stdout.read(&mut buf) {
        Ok(0) => break,
        Ok(n) => {
          framer.accept_bytes(&buf[..n]);
          while let Ok(Some(msg)) = framer.poll_message() {
            process_dap_message(&app, &msg, &pending_requests, &stdin_tx, &seq_counter, &breakpoints, &ws_path);
          }
        }
        Err(_) => break,
      }
    }
  });
}

#[cfg(target_os = "macos")]
fn initialize_and_launch_dap(
  launcher_path: &Path,
  target_binary: &Path,
  profile_sbpl: &str,
  workspace_dir: &str,
) -> Result<(), String> {
  let _ = super::dap::send_dap_request(
    "initialize",
    serde_json::json!({
      "clientID": "journeyman",
      "clientName": "Journeyman Debugger",
      "adapterID": "lldb-dap",
      "linesStartAt1": true,
      "columnsStartAt1": true,
      "pathFormat": "path"
    }),
  )?;

  let _ = super::dap::send_dap_request(
    "launch",
    serde_json::json!({
      "program": launcher_path.to_string_lossy().to_string(),
      "args": [profile_sbpl, "--", target_binary.to_string_lossy().to_string()],
      "cwd": workspace_dir,
      "stopOnEntry": false
    }),
  )?;

  Ok(())
}

#[cfg(target_os = "macos")]
fn start_macos_debug_session(
  app: tauri::AppHandle,
  workspace_dir: String,
  package: Option<String>,
  bin_name: Option<String>,
  breakpoints: Vec<FileBreakpoints>,
) -> Result<(), String> {
  use std::process::{Command, Stdio};

  let lldb_dap_path = find_lldb_dap().ok_or_else(|| "lldb-dap not found".to_string())?;
  let launcher_path = find_sandbox_launcher().ok_or_else(|| {
    "jm_sandbox_launch helper binary not found. Build the project first.".to_string()
  })?;

  let ws_path = Path::new(&workspace_dir);
  if !ws_path.exists() {
    return Err(format!("Workspace directory {} does not exist", workspace_dir));
  }

  let target_binary = resolve_debug_target_binary(&app, ws_path, package.as_deref(), bin_name.as_deref())?;
  // lldb runs the learner's own program, never a Rust tool, so the deny rule always applies.
  let profile_sbpl = crate::sandbox::macos_sandbox_profile(ws_path) + &crate::sandbox::macos::deny_rust_tools_rule();

  // The token reaches the program lldb starts (it inherits lldb-dap's environment), so the sweeps at quit and at the
  // next launch find it like any other learner process (sandbox/lifetime.rs).
  let mut child = Command::new(&lldb_dap_path)
    .env(crate::sandbox::lifetime::RUN_TOKEN_ENV, crate::sandbox::lifetime::instance_token())
    .stdin(Stdio::piped())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .spawn()
    .map_err(|e| format!("Failed to spawn lldb-dap at {:?}: {}", lldb_dap_path, e))?;

  let child_stdin = child.stdin.take().ok_or("Failed to open child stdin")?;
  let child_stdout = child.stdout.take().ok_or("Failed to open child stdout")?;

  let (stdin_tx, stdin_rx) = std::sync::mpsc::channel::<serde_json::Value>();
  let pending_requests: std::sync::Arc<
    std::sync::Mutex<
      std::collections::HashMap<i64, std::sync::mpsc::Sender<serde_json::Value>>,
    >,
  > = std::sync::Arc::new(std::sync::Mutex::new(std::collections::HashMap::new()));

  spawn_dap_stdin_writer(child_stdin, stdin_rx);
  spawn_dap_stdout_reader(app, child_stdout, pending_requests.clone(), stdin_tx.clone(), breakpoints, ws_path.to_path_buf());

  let active = ActiveDebugSession {
    child,
    stdin_tx: stdin_tx.clone(),
    pending_requests,
    seq_counter: std::sync::atomic::AtomicI64::new(1),
  };

  // A session already running is ended first: overwriting it dropped its lldb-dap still running.
  let previous = get_session_store().lock().unwrap_or_else(|e| e.into_inner()).replace(active);
  if let Some(old) = previous {
    end_session(old);
  }

  initialize_and_launch_dap(&launcher_path, &target_binary, &profile_sbpl, &workspace_dir)?;
  Ok(())
}

#[tauri::command]
pub async fn start_debug_session(
  app: tauri::AppHandle,
  workspace_dir: String,
  package: Option<String>,
  bin_name: Option<String>,
  breakpoints: Vec<FileBreakpoints>,
) -> Result<(), String> {
  if !cfg!(target_os = "macos") {
    return Err("Debugging is supported on macOS only.".into());
  }

  #[cfg(target_os = "macos")]
  {
    start_macos_debug_session(app, workspace_dir, package, bin_name, breakpoints)
  }

  #[cfg(not(target_os = "macos"))]
  {
    let _ = (app, workspace_dir, package, bin_name, breakpoints);
    Err("Debugging is supported on macOS only.".into())
  }
}

/// Disconnect, kill and reap a session's lldb-dap (reaped on its own thread: a killed child left unwaited stays a
/// zombie until the app exits).
#[cfg(target_os = "macos")]
fn end_session(mut session: ActiveDebugSession) {
  let _ = session.stdin_tx.send(serde_json::json!({
    "seq": 9999,
    "type": "request",
    "command": "disconnect",
    "arguments": { "terminateDebuggee": true }
  }));
  let _ = session.child.kill();
  std::thread::spawn(move || session.child.wait());
}

#[tauri::command]
pub fn stop_debug_session() -> Result<(), String> {
  if !cfg!(target_os = "macos") {
    return Ok(());
  }

  #[cfg(target_os = "macos")]
  {
    let session = get_session_store().lock().unwrap_or_else(|e| e.into_inner()).take();
    if let Some(session) = session {
      end_session(session);
    }
    Ok(())
  }

  #[cfg(not(target_os = "macos"))]
  {
    Ok(())
  }
}
