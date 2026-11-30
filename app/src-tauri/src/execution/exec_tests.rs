//! Tests for `workspace_exec.rs`.


#[test]
fn test_cargo_workspace_execution() {
  let temp_dir = tempfile::tempdir().unwrap();
  let ws_dir = temp_dir.path().join("workspace");
  std::fs::create_dir_all(&ws_dir).unwrap();

  let cargo_toml = r#"[package]
name = "test_workspace"
version = "0.1.0"
edition = "2021"
"#;
  std::fs::write(ws_dir.join("Cargo.toml"), cargo_toml).unwrap();

  let src_dir = ws_dir.join("src");
  std::fs::create_dir_all(&src_dir).unwrap();

  let main_rs = r#"fn main() {
  println!("Hello Test!");
}
"#;
  std::fs::write(src_dir.join("main.rs"), main_rs).unwrap();

  let output = std::process::Command::new("cargo")
    .arg("check")
    .current_dir(&ws_dir)
    .output()
    .unwrap();

  assert!(output.status.success());
}

/// A workspace program that reports what it was given: its kernel confinement flags (unreadable when confined, since
/// the cage hides `/proc`), whether it could write the file named by its first argument (outside the workspace), its
/// CPU and address-space limits, and one variable the pack's `run.env` declares.
#[cfg(target_os = "linux")]
fn probe_program(ws: &std::path::Path) -> std::path::PathBuf {
  use std::os::unix::fs::PermissionsExt;
  let exe = ws.join("probe");
  let script = "#!/bin/sh\ngrep -E '^(NoNewPrivs|Seccomp):' /proc/self/status\ntouch \"$1\" 2>/dev/null && echo outside=written || echo outside=refused\necho \"cpu=$(ulimit -t)\"\necho \"as=$(ulimit -v)\"\necho \"declared=${JM_DECLARED:-unset}\"\n";
  std::fs::write(&exe, script).unwrap();
  std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o755)).unwrap();
  exe
}

/// A toolchain spec as the webview sends it, with `mode` as its `sandbox.mode` and a `run` command with its own limits.
#[cfg(target_os = "linux")]
fn exe_spec(mode: &str) -> crate::toolchain::Toolchain {
  serde_json::from_value(serde_json::json!({
    "kind": "x", "id": "exe-host-1", "fulfill": "host", "sandbox": { "mode": mode },
    "run": { "env": { "JM_DECLARED": "yes" } },
    "commands": [{ "name": "run", "argv": ["run"], "events": {}, "limits": { "wall_secs": 30, "cpu_secs": 17, "address_space_mb": 2048 } }],
  }))
  .unwrap()
}

/// An app data folder whose installed pack, `exe-pack`, declares `exe_spec(mode)` as its toolchain block.
#[cfg(target_os = "linux")]
fn installed(root: &std::path::Path, mode: &str) -> std::path::PathBuf {
  let app = root.join(format!("appdata-{mode}"));
  let dir = app.join("packs").join("exe-pack");
  std::fs::create_dir_all(&dir).unwrap();
  let m = serde_json::json!({ "id": "exe-pack", "toolchain": exe_spec(mode) });
  std::fs::write(dir.join("manifest.json"), m.to_string()).unwrap();
  app
}

#[cfg(target_os = "linux")]
fn run_probe(app_data: &std::path::Path, spec: &crate::toolchain::Toolchain, ws: &std::path::Path) -> (bool, String) {
  let exe = probe_program(ws);
  let outside = vec![ws.parent().unwrap().join("outside.txt").to_string_lossy().to_string()];
  let host = super::host_mode_spec_for_executables(app_data, Some("exe-pack"), Some(spec)).expect("an attested or confined spec runs");
  let is_host = super::workspace_executable_invocation(host.as_ref(), None, ws, &exe, &outside, ws, false).host;
  let out = super::run_workspace_executable_in(host.as_ref(), None, ws, &exe, &outside, ws).unwrap();
  assert!(out.success, "{}{}", out.stdout, out.stderr);
  (is_host, format!("{}{}", out.stdout, out.stderr))
}

/// The probe ran in the cage: it could not write outside the workspace, and its confinement flags are either set or
/// hidden from it (the cage does not expose `/proc`), never the host's zeroes.
#[cfg(target_os = "linux")]
fn assert_confined(out: &str) {
  assert_eq!(field(out, "outside="), Some("refused"), "{out}");
  assert!(matches!(field(out, "NoNewPrivs:"), None | Some("1")), "{out}");
  assert!(matches!(field(out, "Seccomp:"), None | Some("2")), "{out}");
}

#[cfg(target_os = "linux")]
fn field<'a>(out: &'a str, key: &str) -> Option<&'a str> {
  out.lines().find_map(|l| l.strip_prefix(key)).map(str::trim)
}

/// A confined pack's programs run as they always have: confined, with the default limits, and none of the pack's
/// environment.
#[cfg(target_os = "linux")]
#[test]
fn a_confined_packs_workspace_program_stays_confined() {
  if crate::sandbox::abi_version() < 1 {
    eprintln!("SKIP: no Landlock on this kernel");
    return;
  }
  let tmp = tempfile::tempdir().unwrap();
  let ws = tmp.path().join("ws");
  std::fs::create_dir_all(&ws).unwrap();
  let app = installed(tmp.path(), "confined");
  let (host, out) = run_probe(&app, &exe_spec("confined"), &ws);
  assert!(!host, "{out}");
  assert_confined(&out);
  let default = crate::sandbox::ResourceLimits::default();
  assert_eq!(field(&out, "cpu="), Some(default.cpu_secs.to_string().as_str()), "the default limits: {out}");
  assert_eq!(field(&out, "as="), Some((default.address_space_mb * 1024).to_string().as_str()), "{out}");
  assert_eq!(field(&out, "declared="), Some("unset"), "{out}");
  // And with no toolchain at all (the rust-book pack, a bare shell), the same.
  let exe = probe_program(&ws);
  assert!(!super::workspace_executable_invocation(None, None, &ws, &exe, &[], &ws, false).host);
}

/// A program built inside an attested host-mode pack runs as that pack's commands run: no confinement, the `run`
/// command's CPU limit, no address-space limit, and the pack's `run.env`.
#[cfg(target_os = "linux")]
#[test]
fn an_attested_host_packs_workspace_program_runs_in_host_mode() {
  let tmp = tempfile::tempdir().unwrap();
  let ws = tmp.path().join("ws");
  std::fs::create_dir_all(&ws).unwrap();
  let app = installed(tmp.path(), "host");
  let (host, out) = run_probe(&app, &exe_spec("host"), &ws);
  assert!(host, "{out}");
  assert_eq!(field(&out, "NoNewPrivs:"), Some("0"), "{out}");
  assert_eq!(field(&out, "Seccomp:"), Some("0"), "{out}");
  assert_eq!(field(&out, "outside="), Some("written"), "{out}");
  assert_eq!(field(&out, "cpu="), Some("17"), "the run command's CPU limit: {out}");
  assert_eq!(field(&out, "as="), Some("unlimited"), "no address-space limit in host mode: {out}");
  assert_eq!(field(&out, "declared="), Some("yes"), "the pack's run.env: {out}");
}

/// A spec that claims host mode is not enough: when the installed manifest for that toolchain is confined, or there is
/// none, a workspace program is refused with the terminal's message naming the cause and the fix, and never started,
/// whatever the placed manifest (the webview's spec) says. A confined spec's program still runs, confined.
#[cfg(target_os = "linux")]
#[test]
fn a_workspace_program_never_gets_host_mode_without_the_installed_manifest() {
  let tmp = tempfile::tempdir().unwrap();
  let claim = exe_spec("host");
  let none = tmp.path().join("appdata-none");
  std::fs::create_dir_all(none.join("packs")).unwrap();
  for app in [installed(tmp.path(), "confined"), none] {
    let err = super::host_mode_spec_for_executables(&app, Some("exe-pack"), Some(&claim)).expect_err("refused, not confined");
    assert!(err.contains("host mode") && err.contains("exe-host-1"), "names the cause: {err}");
    assert!(err.contains("install the pack") && err.contains(&app.join("packs").display().to_string()), "and the fix: {err}");
  }
  // A confined spec is not refused: its programs run confined, as before.
  assert!(super::host_mode_spec_for_executables(&installed(tmp.path(), "confined"), Some("exe-pack"), Some(&exe_spec("confined"))).unwrap().is_none());
  assert!(super::host_mode_spec_for_executables(&installed(tmp.path(), "confined"), Some("exe-pack"), None).unwrap().is_none());
}
