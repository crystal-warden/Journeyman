//! Helpers shared by the test files: fixtures and builders the tests of several
//! modules use.

use super::*;
use std::path::PathBuf;

/// One directory per test process that holds every scratch dir the tests make, so nothing is left in the
/// system temp afterwards. It is a `TempDir`, removed when dropped; statics are never dropped, so an `atexit`
/// hook drops it (the test harness exits through `process::exit`, which runs it, after a failing test too).
static SCRATCH: std::sync::Mutex<Option<tempfile::TempDir>> = std::sync::Mutex::new(None);

extern "C" fn drop_scratch() {
  if let Ok(mut g) = SCRATCH.lock() {
    g.take();
  }
}

fn scratch_root() -> PathBuf {
  let mut g = SCRATCH.lock().unwrap_or_else(|e| e.into_inner());
  if g.is_none() {
    *g = Some(tempfile::Builder::new().prefix("jm_tests_").tempdir().unwrap());
    // SAFETY: registers a plain `extern "C"` function that takes no arguments.
    unsafe { libc::atexit(drop_scratch) };
  }
  g.as_ref().unwrap().path().to_path_buf()
}

/// A fresh scratch directory named for `tag`, removed with the rest of the test process's scratch at exit.
pub(crate) fn tmp(tag: &str) -> PathBuf {
  let d = scratch_root().join(format!("jm_ws_{tag}"));
  let _ = std::fs::remove_dir_all(&d);
  std::fs::create_dir_all(&d).unwrap();
  d
}

/// Like `tmp`, but unique on every call, for tests that share a tag.
pub(crate) fn unique_dir(tag: &str) -> PathBuf {
  use std::sync::atomic::{AtomicU32, Ordering};
  static N: AtomicU32 = AtomicU32::new(0);
  let dir = scratch_root().join(format!("journeyman_tc_{tag}_{}", N.fetch_add(1, Ordering::Relaxed)));
  std::fs::create_dir_all(&dir).unwrap();
  dir
}

/// Make a `<root>/bin/<name>` file exist so the resolver treats `root` as a real toolchain.
pub(crate) fn plant_bin(root: &std::path::Path, name: &str) {
  let bin_dir = root.join("bin");
  std::fs::create_dir_all(&bin_dir).unwrap();
  std::fs::write(bin_dir.join(exe(name)), b"#!/bin/sh\n").unwrap();
}

/// The platform file name of a binary (`cargo` / `cargo.exe`) — what the resolver looks for.
pub(crate) fn exe(name: &str) -> String {
  format!("{name}{}", std::env::consts::EXE_SUFFIX)
}

/// `python3` on a stock Windows PATH is the Microsoft Store execution-alias stub; the interpreter is `python`.
pub(crate) fn host_python() -> &'static str {
  if cfg!(windows) { "python" } else { "python3" }
}

pub(crate) fn bwrap_available() -> bool {
  sandbox::find_bwrap().is_some() && cfg!(target_os = "linux")
}

/// Run `script` (a /bin/sh program) through the real sandbox path, confined to `ws`.
pub(crate) fn run_attack_in_sandbox(ws: &std::path::Path, script: &str) -> ToolOutput {
  let cmd = sandbox::wrap_with_bwrap_in(
    std::path::Path::new("/bin/sh"),
    &["-c".to_string(), script.to_string()],
    ws,
    &[],
    &[],
    &sandbox::ResourceLimits::default(),
    None,
  );
  sandbox::run_sandboxed_command(cmd, std::time::Duration::from_secs(10), 51200).unwrap()
}

/// Assemble the sandboxed argv for a declared command: its `argv` template followed by validated
/// caller args. Before `--`, positional specs only (`name@version`) — the toolchain's own option
/// space stays out. After `--`, and only where the command opts in (`passthrough_args`), the args
/// belong to the LEARNER's program inside the sandbox, so a program flag reaches nothing but their
/// own code. Pure (no I/O) so the boundary is unit-tested without a workspace or an `AppHandle`.
#[cfg(test)]
pub(crate) fn assemble_toolchain_argv(
  cmd_spec: &toolchain::ToolchainCommand,
  args: Option<Vec<String>>,
) -> Result<Vec<String>, String> {
  crate::execution::assemble_toolchain_parts(cmd_spec, args).map(|(argv, _)| argv)
}

/// The rust-book pack's company repository (what its Ch 1-03 delivers): a workspace whose member `receive` holds
/// the program under test. Tests that compile a `receive/src/main.rs` write this first, since a new learner's
/// scaffold no longer contains it.
pub(crate) fn write_company_repo(ws: &std::path::Path) {
  std::fs::create_dir_all(ws.join("receive/src")).unwrap();
  std::fs::write(ws.join("Cargo.toml"), "[workspace]\nmembers = [\"receive\"]\nresolver = \"3\"\n").unwrap();
  std::fs::write(
    ws.join("receive/Cargo.toml"),
    "[package]\nname = \"receive\"\nversion = \"0.1.0\"\nedition = \"2024\"\ndefault-run = \"receive\"\n\n[dependencies]\n",
  )
  .unwrap();
}
