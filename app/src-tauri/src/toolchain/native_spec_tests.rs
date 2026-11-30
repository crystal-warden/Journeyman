//! Tests for `toolchain_native_spec.rs`.

use super::*;
use crate::test_support::*;

#[test]
fn placed_rust_book_manifest_toolchain_equals_the_native_spec() {
  // #34 Stage 4 behavior-preservation gate. The rust-book pack now DECLARES its toolchain, so the
  // shell drives it through the generic `run_toolchain(pack_spec)` path instead of the built-in
  // `run_cargo_command(rust_toolchain_spec())`. Those are the same invocation ONLY if the declared
  // spec deep-equals the native one — this asserts exactly that against the real placed manifest,
  // so a drift in the pack's declaration (a changed env var, a dropped command) fails the build
  // rather than silently changing what a learner's `cargo` runs. Skipped when no pack is placed
  // (the bare-shell acid-test state); the pack repo's own CI places it and runs this.
  let manifest_path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../public/packs/rust-book/manifest.json");
  if !manifest_path.exists() { return; }
  let text = std::fs::read_to_string(&manifest_path).expect("read manifest");
  let manifest: serde_json::Value = serde_json::from_str(&text).expect("parse manifest");
  let declared: toolchain::Toolchain = serde_json::from_value(manifest.get("toolchain").unwrap().clone()).unwrap();
  // What cargo runs is compared whole. The lesson's workspace shape is not: the file the editor opens first, its
  // open event and the portfolio layout belong to the guided lessons, and the pack ships without them while they
  // are held out (2026-10-28), so a pack may leave them out without drifting.
  let mut native = rust_toolchain_spec();
  for (field, declared_value) in [
    (&mut native.entry_file, &declared.entry_file),
    (&mut native.entry_event, &declared.entry_event),
    (&mut native.workspace_layout, &declared.workspace_layout),
  ] {
    if declared_value.is_none() {
      *field = None;
    }
  }
  assert_eq!(declared, native, "rust-book's declared toolchain drifted from native spec");
}

#[test]
fn rust_command_grammar_is_the_old_allowed_set() {
  let spec = rust_toolchain_spec();
  for name in ["check", "build", "run", "test", "add"] {
    assert!(spec.command(name).is_some(), "rust must offer {name}");
  }
  // Anything else is rejected at the boundary — the old ALLOWED check, now spec-driven.
  assert!(spec.command("publish").is_none());
  assert!(spec.command("rm").is_none());
}

#[test]
fn argv_assembly_matches_the_old_cargo_rules() {
  let spec = rust_toolchain_spec();
  let check = spec.command("check").unwrap();
  let run = spec.command("run").unwrap();
  let add = spec.command("add").unwrap();

  // Plain subcommand.
  assert_eq!(assemble_toolchain_argv(check, None).unwrap(), vec!["check"]);
  // `cargo add name@version` — a positional spec passes.
  assert_eq!(
    assemble_toolchain_argv(add, Some(vec!["trpl@0.2.0".into()])).unwrap(),
    vec!["add", "trpl@0.2.0"]
  );
  // run opts into `--` passthrough: program args reach only the learner's code.
  assert_eq!(
    assemble_toolchain_argv(run, Some(vec!["--".into(), "needle".into(), "poem.txt".into()])).unwrap(),
    vec!["run", "--", "needle", "poem.txt"]
  );
  // An UNDECLARED flag before `--` (or under a non-passthrough command) is refused. (`--release` is
  // declared for run now, so the refusal is shown with options the pack never declares.)
  assert!(assemble_toolchain_argv(run, Some(vec!["--config".into()])).is_err());
  assert!(assemble_toolchain_argv(run, Some(vec!["--manifest-path".into(), "x".into()])).is_err());
  assert!(assemble_toolchain_argv(check, Some(vec!["--".into()])).is_err());
  assert!(assemble_toolchain_argv(add, Some(vec!["--registry".into()])).is_err());
  // Shell metacharacters never survive the charset gate.
  assert!(assemble_toolchain_argv(run, Some(vec!["a;b".into()])).is_err());
}

#[test]
fn program_field_in_argv_assembly_supports_custom_binary_with_passthrough() {
  let spec = rust_toolchain_spec();
  let rustc_cmd = spec.command("rustc").unwrap();
  assert_eq!(rustc_cmd.program.as_deref(), Some("rustc"));
  let argv = assemble_toolchain_argv(rustc_cmd, Some(vec!["main.rs".into()])).unwrap();
  assert_eq!(argv, vec!["--sysroot=${root}", "main.rs"]);

  let argv_with_flags = assemble_toolchain_argv(rustc_cmd, Some(vec!["-o".into(), "main".into(), "main.rs".into()])).unwrap();
  assert_eq!(argv_with_flags, vec!["--sysroot=${root}", "-o", "main", "main.rs"]);
}

#[test]
fn declared_flags_are_the_only_options_before_passthrough() {
  // A multi-crate workspace needs `-p`; the pack declares it, the shell enforces the declaration.
  let mut test = rust_toolchain_spec().command("test").unwrap().clone();
  test.flags.insert("-p".into(), toolchain::FlagKind::Value);
  test.flags.insert("--release".into(), toolchain::FlagKind::Switch);
  let argv = |a: &[&str]| assemble_toolchain_argv(&test, Some(a.iter().map(|s| s.to_string()).collect()));

  // The declared argv (`test --no-fail-fast`) comes first; the learner's options follow it.
  assert_eq!(argv(&["-p", "qc-core", "gate_ch07"]).unwrap(), vec!["test", "--no-fail-fast", "-p", "qc-core", "gate_ch07"]);
  assert_eq!(argv(&["--release"]).unwrap(), vec!["test", "--no-fail-fast", "--release"]);
  // A value flag takes exactly one clean positional: missing, a flag, or metacharacters are refused.
  assert!(argv(&["-p"]).is_err());
  assert!(argv(&["-p", "--release"]).is_err());
  assert!(argv(&["-p", "a;b"]).is_err());
  // Undeclared options stay refused, including near-spellings of declared ones.
  assert!(argv(&["--package", "qc-core"]).is_err());
  assert!(argv(&["-p=qc-core"]).is_err());
  assert!(argv(&["--config", "x"]).is_err());
  // After `--`, arguments belong to the learner's program, as before.
  assert_eq!(argv(&["--", "--exact"]).unwrap(), vec!["test", "--no-fail-fast", "--", "--exact"]);
  // A prepare step inherits the declared flags only: not the test filter, not the passthrough.
  let (_, flags) = crate::execution::runner::assemble_toolchain_parts(
    &test,
    Some(["-p", "qc-core", "gate_ch07", "--", "--exact"].iter().map(|s| s.to_string()).collect()),
  )
  .unwrap();
  assert_eq!(flags, vec!["-p", "qc-core"]);
}

#[test]
fn a_command_typed_bare_runs_its_bare_argv() {
  // Python's `python` alone opens the interpreter: over the terminal's pipe that needs -i (interactive without a
  // tty) and -u (output as it is printed). Any argument at all means a program, and the ordinary argv.
  let run: crate::toolchain::ToolchainCommand = serde_json::from_value(serde_json::json!({
    "name": "run", "program": "python", "argv": [], "passthrough_args": true, "events": {},
    "bare_argv": ["-i", "-u", "-q"]
  }))
  .unwrap();
  let assemble = |args: &[&str]| {
    crate::execution::runner::assemble_toolchain_parts(&run, Some(args.iter().map(|s| s.to_string()).collect()))
      .map(|(argv, _)| argv)
      .unwrap()
  };
  assert_eq!(assemble(&[]), vec!["-i", "-u", "-q"]);
  assert_eq!(crate::execution::runner::assemble_toolchain_parts(&run, None).unwrap().0, vec!["-i", "-u", "-q"]);
  assert_eq!(assemble(&["triage.py"]), vec!["triage.py"]);
}
