//! Isolation of a run from the host (the inbound direction): what a learner's program can
//! SEE of the app that started it. Each test starts a real program through the sandbox the app uses and checks what it
//! found. Run inside a `systemd-run --user --scope` with MemoryMax and TasksMax, like the containment suite.

#[cfg(target_os = "linux")]
use super::*;
#[cfg(target_os = "linux")]
use std::path::{Path, PathBuf};
use super::sandbox::host_env_passed;

#[cfg(target_os = "linux")]
fn python() -> Option<&'static Path> {
  let py = Path::new("/usr/bin/python3");
  (py.exists() && landlock::abi_version() >= 1 && !std::env::var("JOURNEYMAN_SANDBOX").map(|v| v == "bwrap").unwrap_or(false))
    .then_some(py)
}

#[cfg(target_os = "linux")]
fn workspace(tag: &str) -> PathBuf {
  crate::test_support::unique_dir(&format!("inbound_{tag}"))
}

#[cfg(target_os = "linux")]
fn run(ws: &Path, script: &str, envs: &[(String, String)]) -> crate::ToolOutput {
  let limits = ResourceLimits { wall_secs: 30, ..Default::default() };
  let cmd = wrap_sandboxed_command_in(python().unwrap(), &["-c".into(), script.into()], ws, envs, &[], &limits, false, None);
  run_sandboxed_command_with(cmd, &limits, 256 * 1024).unwrap()
}

/// The list itself: secrets and socket addresses are not on it, the locale and toolchain locations are.
#[test]
fn only_the_listed_host_variables_pass() {
  for name in ["PATH", "HOME", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "CARGO_HOME", "RUSTUP_HOME"] {
    assert!(host_env_passed(name), "{name} passes");
  }
  for name in [
    "GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "ANTHROPIC_API_KEY", "LLAMA_API_KEY", "SSH_AUTH_SOCK",
    "DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "LD_PRELOAD", "LD_LIBRARY_PATH",
    "PYTHONPATH", "PYTHONSTARTUP", "PYTHONHOME", "CARGO_TARGET_DIR", "JOURNEYMAN_SANDBOX", "CARGO_MANIFEST_DIR",
  ] {
    assert!(!host_env_passed(name), "{name} must not pass");
  }
}

/// The app's own environment does not reach the run: a variable the test process has (cargo sets
/// `CARGO_MANIFEST_DIR` for every test binary, standing in for a token in the environment the app was started from) is
/// absent, while what the caller declared, the listed host variables and the sandbox's own (`TMPDIR`, the run token,
/// remote debugging off) are there. It used to inherit everything.
#[cfg(target_os = "linux")]
#[test]
fn a_run_sees_only_the_environment_it_was_given() {
  if python().is_none() {
    eprintln!("[skip] needs Landlock and /usr/bin/python3");
    return;
  }
  let Ok(secret) = std::env::var("CARGO_MANIFEST_DIR") else {
    eprintln!("[skip] CARGO_MANIFEST_DIR is not set (not run by cargo)");
    return;
  };
  let ws = workspace("env");
  let script = r#"
import os
for k in sorted(os.environ):
    print("VAR", k, "=", os.environ[k], flush=True)
"#;
  let out = run(&ws, script, &[("JM_DECLARED".into(), "yes".into())]);
  let _ = std::fs::remove_dir_all(&ws);
  let text = out.stdout;
  assert!(!text.contains(&secret), "the app's environment leaked into the run:\n{text}");
  assert!(!text.contains("VAR CARGO_MANIFEST_DIR"), "{text}");
  assert!(text.contains("VAR JM_DECLARED = yes"), "the caller's own variables still reach the run:\n{text}");
  assert!(text.contains("VAR TMPDIR ="), "{text}");
  assert!(text.contains(&format!("VAR {} =", lifetime::RUN_TOKEN_ENV)), "the run token is still set:\n{text}");
  assert!(text.contains("VAR PYTHON_DISABLE_REMOTE_DEBUG = 1"), "{text}");
  for line in text.lines().filter(|l| l.starts_with("VAR ")) {
    let name = line[4..].split(" =").next().unwrap();
    let ours = ["JM_DECLARED", "TMPDIR", lifetime::RUN_TOKEN_ENV, "PYTHON_DISABLE_REMOTE_DEBUG"];
    assert!(host_env_passed(name) || ours.contains(&name) || name == "LC_CTYPE", "{name} reached the run:\n{text}");
  }
}

/// A run with no `TMPDIR` of its caller's gets the app's hidden scratch folder, not a `target/` in the learner's file
/// tree (a `target/` folder was found in the workspace root that the learner had not made).
#[cfg(target_os = "linux")]
#[test]
fn a_run_leaves_no_target_folder_in_the_workspace() {
  if python().is_none() {
    eprintln!("[skip] needs Landlock and /usr/bin/python3");
    return;
  }
  let ws = workspace("no_target");
  let script = r#"
import os, tempfile
open(os.path.join(os.environ["TMPDIR"], "scratch"), "w").close()
print("TMP", os.environ["TMPDIR"], flush=True)
"#;
  let out = run(&ws, script, &[]);
  let has_target = ws.join("target").exists();
  let scratch_in_hidden = ws.join(".journeyman").join("tmp").join("scratch").exists();
  let _ = std::fs::remove_dir_all(&ws);
  assert!(out.stdout.contains(".journeyman/tmp"), "{}", out.stdout);
  assert!(!has_target, "a target/ folder appeared in the workspace");
  assert!(scratch_in_hidden);
}

/// A descriptor the app holds without close-on-exec (a C library's file or socket) is not open in the run: only the
/// standard streams are. Before, it was inherited and readable from inside the sandbox.
#[cfg(target_os = "linux")]
#[test]
fn a_run_inherits_no_descriptor_but_its_standard_streams() {
  if python().is_none() {
    eprintln!("[skip] needs Landlock and /usr/bin/python3");
    return;
  }
  let ws = workspace("fds");
  let secret = ws.join("outside_secret.txt");
  std::fs::write(&secret, "app-held secret").unwrap();
  let path = std::ffi::CString::new(secret.as_os_str().as_encoded_bytes()).unwrap();
  // SAFETY: open reads a NUL-terminated path live for the call; deliberately without O_CLOEXEC.
  let leaked = unsafe { libc::open(path.as_ptr(), libc::O_RDONLY) };
  assert!(leaked > 2, "opened a descriptor");
  let script = format!(r#"
import os
open_fds = []
for n in range(3, 1024):
    try:
        os.fstat(n); open_fds.append(n)
    except OSError:
        pass
print("OPEN", open_fds, flush=True)
try:
    print("READ", os.read({leaked}, 64), flush=True)
except OSError as e:
    print("READ refused", e.errno, flush=True)
"#);
  // The file lives in the workspace only so the test has somewhere to put it; what matters is that the run did not
  // get the descriptor (it could open the file by name, which is not the question here).
  let out = run(&ws, &script, &[]);
  // SAFETY: closes the descriptor this test opened.
  unsafe { libc::close(leaked) };
  let _ = std::fs::remove_dir_all(&ws);
  assert!(out.stdout.contains("READ refused 9"), "the app's descriptor reached the run:\n{}\n{}", out.stdout, out.stderr);
  assert!(out.stdout.contains("OPEN []"), "only the standard streams are open in the run:\n{}", out.stdout);
}
