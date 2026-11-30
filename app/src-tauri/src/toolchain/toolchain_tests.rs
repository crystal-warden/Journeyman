//! Tests for `toolchain.rs`.

use super::*;

#[test]
fn every_placed_pack_toolchain_deserializes() {
  // Manifests carry frontend-only command semantics the native side does not execute
  // (success_pattern, stdout_artifacts, an `incomplete` event). They must be IGNORED here, never
  // rejected: a strict struct would make every terminal command of such a pack fail in the app.
  // Covers whatever packs are placed; a bare shell skips.
  let packs = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../public/packs");
  let Ok(entries) = std::fs::read_dir(&packs) else { return };
  for entry in entries.flatten() {
    let path = entry.path().join("manifest.json");
    let Ok(text) = std::fs::read_to_string(&path) else { continue };
    let manifest: serde_json::Value = serde_json::from_str(&text).expect("parse manifest");
    if let Some(tc) = manifest.get("toolchain").filter(|t| !t.is_null()) {
      let parsed: Result<toolchain::Toolchain, _> = serde_json::from_value(tc.clone());
      assert!(parsed.is_ok(), "{}: toolchain does not deserialize: {:?}", path.display(), parsed.err());
    }
  }
}

/// A run is stopped at the process margin past what the user already runs. A learner's program (and every command of a
/// non-compiler toolchain: the Python pack's tests, checks, tools) gets 256, a compiler's own commands 512, where cargo
/// runs a rustc per crate and each has its codegen threads. 512 let a fork bomb reach 495 processes and 6.9 GB resident
/// on a 20-core machine; the Python pack's heaviest finished workspace adds at most 18 tasks, and 128 was too tight
/// for the user's other activity during a run (RLIMIT_NPROC counts all of the user's tasks).
#[test]
fn a_learners_program_gets_the_default_process_margin_and_a_compilers_command_the_wide_one() {
  use crate::sandbox::ResourceLimits;
  let spec = |kind: &str| -> toolchain::Toolchain {
    serde_json::from_value(serde_json::json!({ "kind": kind, "binary": "x", "commands": [] })).unwrap()
  };
  assert_eq!((ResourceLimits::default().extra_procs, ResourceLimits::DEFAULT_PROC_MARGIN), (256, 256));
  assert_eq!(toolchain::CommandLimits::resource_limits_for(&spec("python"), None).extra_procs, 256);
  assert_eq!(toolchain::CommandLimits::resource_limits_for(&spec("none"), None).extra_procs, 256);
  assert_eq!(toolchain::CommandLimits::resource_limits_for(&spec("rust"), None).extra_procs, 512);
  // A declared budget changes the rest and keeps the toolchain's margin.
  let declared = toolchain::CommandLimits { wall_secs: Some(240), ..Default::default() };
  let l = toolchain::CommandLimits::resource_limits_for(&spec("python"), Some(&declared));
  assert_eq!((l.wall_secs, l.extra_procs), (240, 256));
  assert_eq!(toolchain::CommandLimits::resource_limits_for(&spec("rust"), Some(&declared)).extra_procs, 512);
  // The control group's task ceiling follows the margin (`margin + 128`), so a run of the default margin is held to 384 tasks.
  assert_eq!(ResourceLimits::default().extra_procs.saturating_add(128), 384);
}

#[test]
fn declared_limits_are_clamped_to_the_shell_ceiling() {
  use crate::sandbox::ResourceLimits;
  // Absent: the tight default, unchanged from before the seam existed.
  assert_eq!(toolchain::CommandLimits::resource_limits_from_declared(None), ResourceLimits::default());
  // Partial: declared fields override, the rest keep the default.
  let build = toolchain::CommandLimits { wall_secs: Some(300), cpu_secs: Some(120), ..Default::default() };
  let l = toolchain::CommandLimits::resource_limits_from_declared(Some(&build));
  assert_eq!((l.wall_secs, l.cpu_secs), (300, 120));
  assert_eq!((l.address_space_mb, l.file_mb), (1024, 50));
  // Excessive or zero requests are clamped: a pack cannot ask for unlimited, or for nothing.
  let greedy = toolchain::CommandLimits {
    wall_secs: Some(u64::MAX),
    cpu_secs: Some(0),
    address_space_mb: Some(1 << 40),
    file_mb: Some(u64::MAX),
    disk_mb: Some(u64::MAX),
    output_kb: Some(u64::MAX),
  };
  let g = toolchain::CommandLimits::resource_limits_from_declared(Some(&greedy));
  assert_eq!(g.wall_secs, ResourceLimits::CEILING.wall_secs);
  assert_eq!(g.cpu_secs, 1);
  assert_eq!(g.address_space_mb, ResourceLimits::CEILING.address_space_mb);
  assert_eq!(g.file_mb, ResourceLimits::CEILING.file_mb);
  assert_eq!(g.disk_mb, ResourceLimits::CEILING.disk_mb);
  assert_eq!(toolchain::CommandLimits::output_bytes_from_declared(Some(&greedy), 50 * 1024), (toolchain::OUTPUT_KB_CEILING * 1024) as usize);
}

#[test]
fn a_command_may_keep_more_output_but_never_less() {
  let keep = |kb: Option<u64>| toolchain::CommandLimits::output_bytes_from_declared(
    Some(&toolchain::CommandLimits { output_kb: kb, ..Default::default() }), 50 * 1024);
  assert_eq!(toolchain::CommandLimits::output_bytes_from_declared(None, 50 * 1024), 50 * 1024);
  assert_eq!(keep(None), 50 * 1024);
  assert_eq!(keep(Some(1024)), 1024 * 1024);
  assert_eq!(keep(Some(1)), 50 * 1024);
  assert_eq!(keep(Some(0)), 50 * 1024);
  let json = r#"{"name":"codemap","argv":["-m","contextcloud.journeyman"],
    "events":{"rerun":null,"passed":"p","failed":"f","ok":null},"limits":{"wall_secs":300,"output_kb":2048}}"#;
  let cmd: toolchain::ToolchainCommand = serde_json::from_str(json).unwrap();
  assert_eq!(cmd.limits.unwrap().output_kb, Some(2048));
}

#[test]
fn a_manifest_command_parses_flags_and_limits() {
  let json = r#"{"name":"test","argv":["test"],"passthrough_args":true,
    "events":{"rerun":null,"passed":"p","failed":"f","ok":null},
    "flags":{"-p":"value","--release":"switch"},
    "limits":{"wall_secs":300,"cpu_secs":120}}"#;
  let c: toolchain::ToolchainCommand = serde_json::from_str(json).unwrap();
  assert_eq!(c.flags.get("-p"), Some(&toolchain::FlagKind::Value));
  assert_eq!(c.limits.unwrap().wall_secs, Some(300));
  // Old manifests without the fields still parse, with no flags and the default budget.
  let old = r#"{"name":"check","argv":["check"],"events":{"rerun":null,"passed":null,"failed":null,"ok":null}}"#;
  let c: toolchain::ToolchainCommand = serde_json::from_str(old).unwrap();
  assert!(c.flags.is_empty() && c.limits.is_none());
}

#[test]
fn extra_path_dirs_come_after_the_toolchain_and_before_the_host() {
  let ws = std::path::Path::new("/ws");
  let root = std::path::Path::new("/tc");
  let extra = [std::path::PathBuf::from("/Library/Developer/CommandLineTools/usr/bin")];
  let path = super::toolchain::build_sandbox_path_with(ws, Some(root), &extra);
  let sep = if cfg!(windows) { ";" } else { ":" };
  let parts: Vec<&str> = path.split(sep).collect();
  // A pack's bundled tools win over the Command Line Tools; the Command Line Tools win over the host PATH.
  // (Windows puts the toolchain root on the path after its `bin`, so count the toolchain's own folders.)
  let own: Vec<String> = super::resolver::toolchain_bin_dirs(root).iter().map(|d| d.to_string_lossy().into_owned()).collect();
  assert_eq!(parts[1], std::path::Path::new("/tc").join("bin").to_string_lossy());
  assert_eq!(parts[1..1 + own.len()], own[..]);
  assert_eq!(parts[1 + own.len()], "/Library/Developer/CommandLineTools/usr/bin");
  assert_eq!(super::toolchain::build_sandbox_path(ws, Some(root)), super::toolchain::build_sandbox_path_with(ws, Some(root), &[]));
}

#[test]
fn a_command_may_ask_to_run_in_the_background_and_any_other_word_is_normal() {
  let parse = |extra: &str| -> ToolchainCommand {
    serde_json::from_str(&format!(r#"{{"name": "codemap", "argv": ["-m", "x"], "events": {{}}{extra}}}"#)).expect("a command parses")
  };
  assert_eq!(parse(r#", "priority": "background""#).priority, CommandPriority::Background);
  assert_eq!(parse("").priority, CommandPriority::Normal, "absent is normal");
  assert_eq!(parse(r#", "priority": "normal""#).priority, CommandPriority::Normal);
  assert_eq!(parse(r#", "priority": "idle""#).priority, CommandPriority::Normal, "a word this build does not know is normal, not an error");
}

/// `sandbox.mode` is `confined` (the default when absent) or `host`; any other value or field is a parse error, so a
/// manifest cannot name a third mode, and `host_mode()` is true only for the declared `host`.
#[test]
fn the_sandbox_mode_is_confined_or_host_and_nothing_else() {
    let parse = |sandbox: serde_json::Value| serde_json::from_value::<Toolchain>(serde_json::json!({ "kind": "x", "sandbox": sandbox }));
    assert!(!serde_json::from_value::<Toolchain>(serde_json::json!({ "kind": "x" })).unwrap().host_mode());
    assert!(!parse(serde_json::json!({})).unwrap().host_mode());
    assert!(!parse(serde_json::json!({ "mode": "confined" })).unwrap().host_mode());
    assert!(parse(serde_json::json!({ "mode": "host" })).unwrap().host_mode());
    for bad in [
        serde_json::json!({ "mode": "unrestricted" }),
        serde_json::json!({ "mode": "Host" }),
        serde_json::json!({ "mode": true }),
        serde_json::json!({ "mode": "host", "gpu": true }),
        serde_json::json!("host"),
    ] {
        assert!(parse(bad.clone()).is_err(), "{bad} must be refused");
    }
    // A confined spec serializes without the field, so the webview round trip is unchanged.
    let confined: Toolchain = serde_json::from_value(serde_json::json!({ "kind": "x" })).unwrap();
    assert!(serde_json::to_value(&confined).unwrap().get("sandbox").is_none());
}
