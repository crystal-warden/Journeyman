//! The app's commands that start, stop and report on a learner's server program.

use super::*;
use crate::toolchain;
use crate::workspace::*;

/// Serve the learner's workspace: their server runs in the FULL sandbox, one forwarded port
/// reaches it from a real browser. See `serve.rs` for the boundary story.
#[tauri::command]
pub fn serve_workspace(
  app: tauri::AppHandle,
  package: Option<String>,
  port: Option<u16>,
) -> Result<String, String> {
  let ws_dir = get_workspace_dir(&app)?;
  // Serve mode is the rust-book web-server feature. It used to scaffold the rust project into
  // whatever workspace was active, writing Cargo.toml and src/main.rs into a PrismPath or python
  // workspace. It now requires an existing Cargo project and scaffolds nothing.
  if !ws_dir.join("Cargo.toml").exists() {
    return Err("serve runs a Rust web server, and this pack's workspace is not a Cargo project".into());
  }
  let (cargo_bin, toolchain_root) = toolchain::resolve_bundled_cargo(&app);
  let req = serve::ServeRequest { package, port: port.unwrap_or(serve::SERVE_PORT) };
  serve::start_cargo(&ws_dir, &req, &cargo_bin, toolchain_root.as_deref())
}

/// Stop one server by port, or every server when no port is given.
#[tauri::command]
pub fn serve_stop(port: Option<u16>) -> Result<String, String> {
  serve::stop(port)
}

/// The running servers, one line each, for `serve status`.
#[tauri::command]
pub fn serve_status() -> String {
  let running = serve::status();
  if running.is_empty() {
    return "nothing is being served".into();
  }
  running
    .iter()
    .map(|(port, pkg)| match pkg {
      Some(p) => format!("{port}  {p}  http://127.0.0.1:{port}"),
      None => format!("{port}  http://127.0.0.1:{port}"),
    })
    .collect::<Vec<_>>()
    .join("\n")
}
