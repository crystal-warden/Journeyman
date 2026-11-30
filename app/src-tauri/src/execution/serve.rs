//! Sandboxed serve mode — the outside half (see `src/bin/serve_bridge.rs` for the inside half).
//!
//! The learner's server runs INSIDE the full sandbox, exactly as the book wrote it, and a real
//! browser on the host reaches it. How depends on what the sandbox's network looks like:
//!
//! - **A private network namespace** (Linux with bubblewrap): the server binds loopback in its own
//!   namespace, which is not the host's. One unix socket in the workspace (already the rw bind)
//!   crosses the boundary; this module forwards a real localhost TCP port to it, so the browser
//!   reaches the learner's server while learner code still has no route to anything else.
//! - **The host's loopback** (macOS `sandbox-exec`, or a Linux without bubblewrap): there is no
//!   namespace to bridge, and a forwarder would collide with the server on the same port. The server
//!   binds the host's loopback directly, which the macOS profile permits only for
//!   `sandbox::LOOPBACK_PORTS` and outbound connections only to that range, so the browser connects
//!   straight to it.
//!
//! Several servers may run at once, one per port (the ch17 intake service and the ch21 portal for the
//! finale), each with its own package (`cargo run -p <package>`) and captured output. Every server
//! runs in its own process group, so stopping it stops everything it started.

#[cfg(unix)]
use super::relay::spawn_pipe_pair;
#[cfg(unix)]
use std::io::Read;
#[cfg(unix)]
use std::net::TcpListener;
#[cfg(unix)]
use std::os::unix::net::UnixStream;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::Child;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(unix)]
use std::time::Duration;

/// The port the book's ch21 server binds — forwarded 1:1 so the learner's browser URL is the
/// book's URL. The default when `serve` is given no port.
pub const SERVE_PORT: u16 = 7878;
#[cfg(unix)]
const OUTPUT_CAP: usize = 64 * 1024;

/// What to serve: the workspace package whose binary runs (`None` = the workspace's only binary, as
/// plain `cargo run` chooses) and the loopback port that binary binds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ServeRequest {
  pub package: Option<String>,
  pub port: u16,
}

impl Default for ServeRequest {
  fn default() -> Self {
    Self { package: None, port: SERVE_PORT }
  }
}

impl ServeRequest {
  /// Refuse a port outside the learner range (on macOS the sandbox would refuse it anyway, so failing
  /// here gives the learner the reason) and a package name that is not a plain crate name.
  pub fn validate(&self) -> Result<(), String> {
    let range = crate::sandbox::LOOPBACK_PORTS;
    if !range.contains(&self.port) {
      return Err(format!(
        "port {} is outside the learner range {}..={}; bind your server to a port in that range",
        self.port,
        range.start(),
        range.end()
      ));
    }
    if let Some(p) = &self.package {
      let ok = !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
      if !ok {
        return Err(format!("not a package name: {p}"));
      }
    }
    Ok(())
  }

  fn cargo_argv(&self) -> Vec<String> {
    let mut argv = vec!["run".to_string()];
    if let Some(p) = &self.package {
      argv.extend(["-p".to_string(), p.clone()]);
    }
    argv
  }
}

pub struct ServeHandle {
  child: Child,
  stop: Arc<AtomicBool>,
  output: Arc<Mutex<String>>,
  package: Option<String>,
}

/// The running servers, by port.
static ACTIVE: Mutex<BTreeMap<u16, ServeHandle>> = Mutex::new(BTreeMap::new());

#[cfg(unix)]
fn append_capped(buf: &Arc<Mutex<String>>, chunk: &str) {
  let mut guard = buf.lock().unwrap_or_else(|e| e.into_inner());
  guard.push_str(chunk);
  if guard.len() > OUTPUT_CAP {
    let cut = guard.len() - OUTPUT_CAP;
    guard.drain(..cut);
  }
}

/// Locate the serve-bridge binary built alongside whatever is running (the app, or the
/// learner_loop gate). Packaging note: a bundled build must ship it as a resource; until that
/// pass happens, serve mode is a dev-run capability and says so when the binary is absent.
#[cfg(unix)]
fn find_bridge() -> Option<PathBuf> {
  let exe = std::env::current_exe().ok()?;
  let mut dir = exe.parent()?.to_path_buf();
  for _ in 0..3 {
    let candidate = dir.join("serve_bridge");
    if candidate.exists() {
      return Some(candidate);
    }
    dir = dir.parent()?.to_path_buf();
  }
  None
}

/// Whether the sandbox gives the server a private network namespace (so a bridge is needed and the
/// host port is free for the forwarder), or the host's loopback (so the server binds it directly).
#[cfg(unix)]
fn sandbox_has_private_network() -> bool {
  #[cfg(target_os = "linux")]
  {
    matches!(crate::sandbox::linux_backend(), crate::sandbox::LinuxBackend::Bwrap(_))
  }
  #[cfg(not(target_os = "linux"))]
  false
}

#[cfg(unix)]
fn validate_landlock_abi_for_serve() -> Result<(), String> {
  #[cfg(target_os = "linux")]
  {
    match crate::sandbox::linux_backend() {
      crate::sandbox::LinuxBackend::Landlock { abi } => serve_refusal_for_landlock_abi(abi),
      crate::sandbox::LinuxBackend::Bwrap(_) => Ok(()),
      crate::sandbox::LinuxBackend::Refused(reason) => Err(reason),
    }
  }
  #[cfg(not(target_os = "linux"))]
  Ok(())
}

/// Serve on Linux's default (Landlock) path needs ABI 4 (Linux 6.7), the first that confines TCP ports: below it the
/// wrap gives the server no sockets at all (it never runs unconfined), so serve is refused here with the reason rather
/// than started to fail at its first `bind`.
#[cfg(target_os = "linux")]
fn serve_refusal_for_landlock_abi(abi: i32) -> Result<(), String> {
  if abi < 4 {
    return Err(format!(
      "serve mode is unavailable: Landlock ABI 4 (Linux 6.7+) is required to bind host loopback safely (running ABI {abi})"
    ));
  }
  Ok(())
}

#[cfg(unix)]
fn prepare_bridged_cmd(
  ws_dir: &Path,
  port: u16,
  req: &ServeRequest,
  build_invocation: impl FnOnce(&Path, &[String]) -> std::process::Command,
) -> Result<(std::process::Command, PathBuf), String> {
  let bridge_src = find_bridge()
    .ok_or("serve-bridge binary not found (build it with `cargo build --features serve-bridge`; packaged serve mode is a pending packaging pass)")?;
  // The app writes here unconfined, so `.journeyman` and the two names in it are taken only when no link is on the
  // way: a link a learner's program left would have had the bridge copied, its mode set and the socket removed
  // outside the workspace.
  let helper_dir = crate::workspace::plumbing_dir(ws_dir, ".journeyman")?;
  let sock = helper_dir.join(format!("serve-{port}.sock"));
  // One bridge copy per port: overwriting a bridge that another serve is executing fails on Linux
  // (the binary is busy), so concurrent serves each get their own.
  let bridge_ws = helper_dir.join(format!("serve-bridge-{port}"));
  for name in [&bridge_ws, &sock] {
    if name.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) {
      std::fs::remove_file(name).map_err(|e| e.to_string())?;
    }
  }
  std::fs::copy(&bridge_src, &bridge_ws).map_err(|e| format!("copy bridge: {e}"))?;
  {
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&bridge_ws, std::fs::Permissions::from_mode(0o755))
      .map_err(|e| e.to_string())?;
  }
  let _ = std::fs::remove_file(&sock);
  let mut argv: Vec<String> =
    vec!["--sock".into(), sock.to_string_lossy().into_owned(), "--port".into(), port.to_string(), "--".into(), "cargo".into()];
  argv.extend(req.cargo_argv());
  Ok((build_invocation(&bridge_ws, &argv), sock))
}

#[cfg(unix)]
fn attach_output_readers(child: &mut Child) -> Arc<Mutex<String>> {
  let output = Arc::new(Mutex::new(String::new()));
  for stream in [
    child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>),
    child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>),
  ]
  .into_iter()
  .flatten()
  {
    let sink = output.clone();
    let mut stream = stream;
    std::thread::spawn(move || {
      let mut buf = [0u8; 8192];
      loop {
        match stream.read(&mut buf) {
          Ok(0) | Err(_) => break,
          Ok(n) => append_capped(&sink, &String::from_utf8_lossy(&buf[..n])),
        }
      }
    });
  }
  output
}

#[cfg(unix)]
fn start_tcp_forwarder(port: u16, sock: PathBuf, stop: Arc<AtomicBool>, child: &mut Child) -> Result<(), String> {
  // The forwarder: real TCP outside -> unix socket -> (bridge) -> learner's loopback inside.
  let listener = match TcpListener::bind(("127.0.0.1", port)) {
    Ok(l) => l,
    Err(e) => {
      stop_server_process(child);
      return Err(format!("port {port} unavailable: {e}"));
    }
  };
  listener.set_nonblocking(true).map_err(|e| e.to_string())?;
  let stop_thread = stop;
  let sock_thread = sock;
  std::thread::spawn(move || {
    while !stop_thread.load(Ordering::Relaxed) {
      match listener.accept() {
        Ok((tcp, _)) => {
          // The bridge binds its socket after the sandbox starts; retry briefly.
          let mut unix = None;
          for _ in 0..100 {
            match UnixStream::connect(&sock_thread) {
              Ok(u) => {
                unix = Some(u);
                break;
              }
              Err(_) => std::thread::sleep(Duration::from_millis(100)),
            }
          }
          let Some(unix) = unix else { continue };
          let _ = tcp.set_nonblocking(false);
          spawn_pipe_pair(tcp, unix);
        }
        Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
          std::thread::sleep(Duration::from_millis(50));
        }
        Err(_) => break,
      }
    }
  });
  Ok(())
}

/// Serve a Rust workspace: [`start`] with the one serve assembly, `cargo_serve_invocation` (the cargo assembly every
/// command uses, with the learner's loopback allowance). The app's `serve_workspace` and the `learner_loop` gate both
/// call this, so the gate proves what the app runs. Serve once went through `cargo_sandbox_invocation`, which grants no
/// sockets, and on Linux's default (Landlock) path the ch21 server's `bind 127.0.0.1:7878` failed with
/// `PermissionDenied` (2026-11-14).
pub fn start_cargo(
  ws_dir: &Path,
  req: &ServeRequest,
  cargo_bin: &Path,
  toolchain_root: Option<&Path>,
) -> Result<String, String> {
  start(ws_dir, req, cargo_bin, |program, argv| super::cargo_serve_invocation(ws_dir, program, toolchain_root, argv))
}

/// Start serving one workspace package on one port. `build_invocation(program, argv)` must be the serve assembly,
/// `cargo_serve_invocation` ([`start_cargo`] passes it), which carries the loopback allowance an ordinary run lacks; the
/// program is the bridge on a private-namespace sandbox and `cargo_bin` itself on the host's loopback.
#[cfg(unix)]
pub fn start(
  ws_dir: &Path,
  req: &ServeRequest,
  cargo_bin: &Path,
  build_invocation: impl FnOnce(&Path, &[String]) -> std::process::Command,
) -> Result<String, String> {
  req.validate()?;
  validate_landlock_abi_for_serve()?;

  let port = req.port;
  let mut active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
  if active.contains_key(&port) {
    return Err(format!("already serving on {port} — run `serve stop {port}` first"));
  }

  let bridged = sandbox_has_private_network();
  let (mut cmd, sock) = if bridged {
    prepare_bridged_cmd(ws_dir, port, req, build_invocation)?
  } else {
    (build_invocation(cargo_bin, &req.cargo_argv()), PathBuf::new())
  };

  {
    // Its own process group, so `stop` reaches cargo, the learner's server, and anything it spawned,
    // even where the sandbox has no die-with-parent (macOS).
    use std::os::unix::process::CommandExt;
    cmd.process_group(0);
  }
  cmd
    .stdin(std::process::Stdio::null())
    .stdout(std::process::Stdio::piped())
    .stderr(std::process::Stdio::piped());
  let mut child = cmd.spawn().map_err(|e| format!("spawn serve: {e}"))?;
  let output = attach_output_readers(&mut child);
  let stop = Arc::new(AtomicBool::new(false));

  if bridged {
    start_tcp_forwarder(port, sock, stop.clone(), &mut child)?;
  }

  active.insert(port, ServeHandle { child, stop, output, package: req.package.clone() });
  let what = req.package.as_deref().map(|p| format!("{p} ")).unwrap_or_default();
  Ok(format!(
    "serving {what}— open http://127.0.0.1:{port} in your browser. `serve stop {port}` when done."
  ))
}

/// Kill the server's whole process group, then reap the direct child. The group is still ours: nothing reaps a server's
/// child except this function (it is never polled with `try_wait`), so until the `wait` the leader stays at least a
/// zombie, its pid reserved, and the group id cannot be reused by an unrelated process.
fn stop_server_process(child: &mut Child) {
  crate::sandbox::lifetime::kill_group(child.id());
  let _ = child.kill();
  let _ = child.wait();
}

/// Stop one server (`Some(port)`) or every server (`None`); returns each one's captured output tail
/// (the learner's println!s).
pub fn stop(port: Option<u16>) -> Result<String, String> {
  let mut active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
  let ports: Vec<u16> = match port {
    Some(p) if active.contains_key(&p) => vec![p],
    Some(p) => return Err(format!("nothing is being served on {p}")),
    None if active.is_empty() => return Err("nothing is being served".into()),
    None => active.keys().copied().collect(),
  };
  let mut reports = Vec::new();
  for p in ports {
    let Some(mut handle) = active.remove(&p) else { continue };
    handle.stop.store(true, Ordering::Relaxed);
    stop_server_process(&mut handle.child);
    let output = handle.output.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let tail: String = output.chars().skip(output.chars().count().saturating_sub(2000)).collect();
    let name = handle.package.map(|n| format!(" ({n})")).unwrap_or_default();
    reports.push(if tail.is_empty() {
      format!("stopped {p}{name} (no output captured)")
    } else {
      format!("stopped {p}{name}. output:\n{tail}")
    });
  }
  Ok(reports.join("\n"))
}

/// The ports currently being served, with their packages, for `serve status`.
pub fn status() -> Vec<(u16, Option<String>)> {
  let active = ACTIVE.lock().unwrap_or_else(|e| e.into_inner());
  active.iter().map(|(p, h)| (*p, h.package.clone())).collect()
}

/// A server's output so far (for the gate; the terminal shows it on stop).
pub fn output_snapshot(port: u16) -> Option<String> {
  ACTIVE
    .lock()
    .unwrap_or_else(|e| e.into_inner())
    .get(&port)
    .map(|h| h.output.lock().unwrap_or_else(|e| e.into_inner()).clone())
}

/// Windows: serve mode is not available yet, and says so. The cage (AppContainer) blocks loopback
/// for its processes; making same-container loopback safe needs verification on the Windows box, so
/// the honest answer until then is a refusal with the reason, not an emulation.
#[cfg(not(unix))]
pub fn start(
  _ws_dir: &Path,
  req: &ServeRequest,
  _cargo_bin: &Path,
  _build_invocation: impl FnOnce(&Path, &[String]) -> std::process::Command,
) -> Result<String, String> {
  Err(format!(
    "serve mode is not available on Windows yet: the sandbox (AppContainer) blocks loopback, and \
     opening port {} safely is pending verification on Windows. `cargo run` still works.",
    req.port
  ))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[cfg(target_os = "linux")]
  #[test]
  fn serve_is_refused_below_landlock_abi_4_with_the_reason() {
    for abi in [0, 1, 3] {
      let err = serve_refusal_for_landlock_abi(abi).unwrap_err();
      assert!(err.contains("Landlock ABI 4") && err.contains(&format!("running ABI {abi}")), "{err}");
    }
    assert!(serve_refusal_for_landlock_abi(4).is_ok());
    assert!(serve_refusal_for_landlock_abi(6).is_ok());
  }

  #[test]
  fn serve_requests_stay_in_the_learner_range_with_plain_package_names() {
    assert!(ServeRequest::default().validate().is_ok());
    assert!(ServeRequest { package: Some("defect-intake".into()), port: 7879 }.validate().is_ok());
    assert!(ServeRequest { package: None, port: 8080 }.validate().is_err());
    assert!(ServeRequest { package: None, port: 22 }.validate().is_err());
    assert!(ServeRequest { package: Some("a;b".into()), port: 7878 }.validate().is_err());
    assert!(ServeRequest { package: Some(String::new()), port: 7878 }.validate().is_err());
    assert_eq!(
      ServeRequest { package: Some("supplier-portal".into()), port: 7878 }.cargo_argv(),
      vec!["run", "-p", "supplier-portal"]
    );
  }
}
