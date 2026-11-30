//! Tests for `toolchain_runner.rs`.

use super::*;
use crate::sandbox;
use crate::test_support::*;
use crate::toolchain;
use crate::workspace::*;
use crate::{PreparedRun, MAX_OUTPUT_BYTES};

#[test]
fn cargo_install_offline_and_custom_subcommand_proof() {
  let (base, triple) = (std::path::Path::new(env!("CARGO_MANIFEST_DIR")), toolchain::get_target_triple());
  let root = toolchain::resolve_toolchain_in_roots(&[base.join("toolchains/rust-book").join(triple)], "cargo").1.unwrap_or_default();
  let manifest = base.join("../public/packs/rust-book/manifest.json");
  if !root.join("bin/cargo").exists() || !manifest.exists() { return; }
  let spec: toolchain::Toolchain = serde_json::from_value(serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(&manifest).unwrap()).unwrap()["toolchain"].clone()).unwrap();
  let ws = unique_dir("cargo_install_proof");
  scaffold_workspace(&spec, &ws, Some(&root)).unwrap();
  std::fs::write(ws.join("sample.txt"), "apple\nbanana_proof_target\ncherry\n").unwrap();
  let out_inst = run_toolchain_in(&ws, &root.join("bin/cargo"), Some(root.clone()), &spec, "install", Some(vec!["ripgrep".into()]), None, None).unwrap();
  assert!(out_inst.success, "cargo install ripgrep failed:\n{}", out_inst.stderr);
  let rg_bin = ws.join(".journeyman/tools/bin/rg");
  assert!(rg_bin.exists(), "rg binary should be installed in .journeyman/tools/bin/rg");
  let (limits, profile) = (sandbox::ResourceLimits::default(), sandbox::SandboxProfile::detect(None));
  let rg_cmd = sandbox::wrap_with_bwrap_in(&rg_bin, &["banana_proof_target".into(), "sample.txt".into()], &ws, &[], &profile.extra_ro_paths, &limits, Some(&ws));
  let rg_out = sandbox::run_sandboxed_command_with(rg_cmd, &limits, MAX_OUTPUT_BYTES).unwrap();
  assert!(rg_out.stdout.contains("banana_proof_target"), "rg output missing pattern:\n{}", rg_out.stdout);
  let out_new = run_toolchain_in(&ws, &root.join("bin/cargo"), Some(root.clone()), &spec, "new", Some(vec!["--vcs".into(), "none".into(), "cargo-hello".into()]), None, None).unwrap();
  assert!(out_new.success, "cargo new cargo-hello failed:\n{}", out_new.stderr);
  let out_inst_h = run_toolchain_in(&ws, &root.join("bin/cargo"), Some(root.clone()), &spec, "install", Some(vec!["--path".into(), ".".into()]), None, Some("cargo-hello")).unwrap();
  assert!(out_inst_h.success, "cargo install --path . failed:\n{}", out_inst_h.stderr);
  let out_hello = run_toolchain_in(&ws, &root.join("bin/cargo"), Some(root.clone()), &spec, "hello", None, None, None).unwrap();
  assert!(out_hello.stdout.contains("Hello, world!"), "cargo hello failed:\n{}", out_hello.stdout);
  println!("=== CARGO INSTALL PROOF OUTPUT ===\n$ cargo install ripgrep\n$ rg banana_proof_target sample.txt\n{}\n$ cargo new cargo-hello && cd cargo-hello && cargo install --path .\n$ cargo hello\n{}\n=== END PROOF OUTPUT ===", rg_out.stdout.trim(), out_hello.stdout.trim());
  let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn cargo_install_carries_the_vendored_source_replacement_on_its_command_line() {
  // `cargo install <crate>` reads configuration rooted at CARGO_HOME, not at the workspace, so the
  // workspace's `.cargo/config.toml` never reaches it; the replacement has to ride on the command.
  let ws = std::path::Path::new("/w");
  let mut argv: Vec<String> = vec!["install".into(), "ripgrep".into()];
  // The root is joined as the code joins it, so it carries the platform's separator.
  let tools = ws.join(".journeyman/tools").to_string_lossy().into_owned();
  adjust_install_argv(&mut argv, ws, Some(std::path::Path::new("/p/vendor")));
  assert_eq!(
    argv,
    ["install", "ripgrep", "--root", &tools, "--config", "source.crates-io.replace-with=\"vendored-sources\"", "--config", "source.vendored-sources.directory='/p/vendor'"],
  );
  // A path holding a quote is written as an escaped basic string, a Windows path stays literal.
  let mut quoted: Vec<String> = vec!["install".into(), "x".into()];
  adjust_install_argv(&mut quoted, ws, Some(std::path::Path::new("/o'brien/vendor")));
  assert_eq!(quoted.last().unwrap(), "source.vendored-sources.directory=\"/o'brien/vendor\"");
  assert_eq!(runner::toml_string("C:\\Users\\a b\\vendor"), "'C:\\Users\\a b\\vendor'");
  // No vendored sources (a host cargo) adds only the root; a learner's own --config is left alone.
  let mut host: Vec<String> = vec!["install".into(), "x".into()];
  adjust_install_argv(&mut host, ws, None);
  assert_eq!(host, ["install", "x", "--root", &tools]);
  let mut own: Vec<String> = vec!["install".into(), "x".into(), "--config".into(), "net.offline=true".into()];
  adjust_install_argv(&mut own, ws, Some(std::path::Path::new("/p/vendor")));
  assert_eq!(own.iter().filter(|a| *a == "--config").count(), 1);
}

#[test]
fn checkpoint_macro_pauses_interactively_and_resumes_on_continue_and_passes_non_interactively() {
  let _serial = interactive::TEST_SERIAL.lock().unwrap_or_else(|e| e.into_inner());
  let (base, triple) = (std::path::Path::new(env!("CARGO_MANIFEST_DIR")), toolchain::get_target_triple());
  let root = toolchain::resolve_toolchain_in_roots(&[base.join("toolchains/rust-book").join(triple)], "cargo").1.unwrap_or_default();
  let manifest = base.join("../public/packs/rust-book/manifest.json");
  if !root.join("bin/cargo").exists() || !manifest.exists() { return; }
  let spec: toolchain::Toolchain = serde_json::from_value(serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(&manifest).unwrap()).unwrap()["toolchain"].clone()).unwrap();
  let ws = unique_dir("checkpoint_test");
  write_company_repo(&ws);
  std::fs::write(ws.join("receive/src/main.rs"), "use std::io;\nfn main() {\n    eprintln!(\"\\u{001e}JM-CHECKPOINT/1 {{\\\"file\\\": \\\"receive/src/main.rs\\\", \\\"line\\\": 4, \\\"values\\\": [{{\\\"name\\\": \\\"total\\\", \\\"value\\\": \\\"44\\\"}}]}}\");\n    let mut line = String::new();\n    io::stdin().read_line(&mut line).ok();\n    println!(\"resumed with: {}\", line.trim());\n}\n").unwrap();
  let cargo = root.join("bin/cargo");

  // 1. Interactive test: program pauses, waits for \u001eJM-CONTINUE, resumes and exits successfully.
  let (argv, mut limits) = match prepare_toolchain_run(&ws, &cargo, Some(root.clone()), &spec, "run", None, None, None).unwrap() {
    PreparedRun::Ready { argv, limits, .. } => (argv, limits),
    PreparedRun::Failed(out) => panic!("compile failed: {}", out.stderr),
  };
  limits.wall_secs = 60;
  let cmd = toolchain_sandbox_invocation_with(&ws, &cargo, Some(&root), &spec, &argv, &limits, None);
  let (tx, rx) = std::sync::mpsc::channel();
  let tx = std::sync::Mutex::new(tx);
  interactive::start(cmd, &limits, std::sync::Arc::new(move |e| { let _ = tx.lock().unwrap().send(e); })).unwrap();

  let mut seen_stderr = String::new();
  while !seen_stderr.contains("JM-CHECKPOINT/1") {
    if let Ok(interactive::InteractiveEvent::Output { text, .. }) = rx.recv_timeout(std::time::Duration::from_secs(60)) {
      seen_stderr.push_str(&text);
    }
  }
  interactive::send_line("\u{001e}JM-CONTINUE").unwrap();
  let exit = loop {
    match rx.recv_timeout(std::time::Duration::from_secs(60)).expect("program should finish") {
      e @ interactive::InteractiveEvent::Exit { .. } => break e,
      _ => continue,
    }
  };
  if let interactive::InteractiveEvent::Exit { success, stdout, stderr, .. } = exit {
    assert!(success, "interactive run failed: {stderr}");
    assert!(stdout.contains("resumed with: \u{001e}JM-CONTINUE"), "stdout missing continue output: {stdout}");
  }

  // 2. Non-interactive test: same program run non-interactively exits successfully without anyone resuming it.
  let out = run_toolchain_in(&ws, &cargo, Some(root.clone()), &spec, "run", None, None, None).unwrap();
  assert!(out.success, "non-interactive run failed: {}\n{}", out.stdout, out.stderr);
  let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn doc_tests_run_and_a_compile_fail_gate_is_reported_by_name() {
  // Doc tests used to fail outright in-app (rustdoc could not find rustc; see BUNDLE_SYSROOT_SUBDIR),
  // and a `compile_fail` gate passes on ANY compile error, so a broken doc-test environment would have
  // made every compile-fail gate pass falsely. This runs a real one: it must pass while cases cannot
  // be added to eaches, and FAIL once someone makes that compile.
  let (base, triple) = (std::path::Path::new(env!("CARGO_MANIFEST_DIR")), toolchain::get_target_triple());
  let root = toolchain::resolve_toolchain_in_roots(&[base.join("toolchains/rust-book").join(triple)], "cargo").1.unwrap_or_default();
  let manifest = base.join("../public/packs/rust-book/manifest.json");
  if !root.join("bin/cargo").exists() || !manifest.exists() { return; }
  let spec: toolchain::Toolchain = serde_json::from_value(serde_json::from_str::<serde_json::Value>(&std::fs::read_to_string(&manifest).unwrap()).unwrap()["toolchain"].clone()).unwrap();
  let ws = unique_dir("doctest_gate");
  std::fs::create_dir_all(ws.join("src")).unwrap();
  std::fs::write(ws.join("Cargo.toml"), "[package]\nname = \"units\"\nversion = \"0.1.0\"\nedition = \"2024\"\n").unwrap();
  let lib = "pub struct Eaches(pub u32);\npub struct Cases(pub u32);\nimpl std::ops::Add for Eaches { type Output = Eaches; fn add(self, o: Eaches) -> Eaches { Eaches(self.0 + o.0) } }\n\n/// ```compile_fail\n/// let _ = units::Eaches(3) + units::Cases(2);\n/// ```\n#[allow(dead_code)]\nfn gate_ch20_cases_never_add_to_eaches() {}\n";
  std::fs::write(ws.join("src/lib.rs"), lib).unwrap();
  // Create the scaffold's src/main.rs-free package: the scaffold is create-once and only adds plumbing here.
  let cargo = root.join("bin/cargo");
  let out = run_toolchain_in(&ws, &cargo, Some(root.clone()), &spec, "test", Some(vec!["--doc".into()]), None, None).unwrap();
  assert!(out.success, "doc tests must run in the sandbox:\n{}\n{}", out.stdout, out.stderr);
  let gate_line = out
    .stdout
    .lines()
    .find(|l| l.contains("gate_ch20_cases_never_add_to_eaches"))
    .unwrap_or_else(|| panic!("the gate is reported by name:\n{}", out.stdout));
  assert!(gate_line.contains("compile fail") && gate_line.ends_with("... ok"), "{gate_line}");
  // Now make it compile: the gate must fail, never pass vacuously.
  let broken = lib.replace(
    "\n\n/// ```compile_fail",
    "\nimpl std::ops::Add<Cases> for Eaches { type Output = Eaches; fn add(self, o: Cases) -> Eaches { Eaches(self.0 + o.0) } }\n\n/// ```compile_fail",
  );
  std::fs::write(ws.join("src/lib.rs"), broken).unwrap();
  let out = run_toolchain_in(&ws, &cargo, Some(root.clone()), &spec, "test", Some(vec!["--doc".into()]), None, None).unwrap();
  assert!(!out.success, "a compile_fail gate whose code compiles must fail:\n{}", out.stdout);
  let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn argv_placeholders_resolved_and_skipped_when_absent() {
  let ws = unique_dir("argv_placeholder_test");
  let root = ws.join("tc");
  let rustc_bin = root.join("bin/rustc");
  let spec = toolchain::rust_toolchain_spec();
  // Verify rustc argv template carries --sysroot=${root}
  let rustc_cmd = spec.command("rustc").unwrap();
  assert!(rustc_cmd.argv.contains(&"--sysroot=${root}".to_string()));

  // When toolchain_root is Some, --sysroot=${root} resolves to the root path
  let prep = prepare_toolchain_run(&ws, &rustc_bin, Some(root.clone()), &spec, "rustc", Some(vec!["main.rs".into()]), None, None).unwrap();
  if let PreparedRun::Ready { argv, .. } = prep {
    assert_eq!(argv, vec![format!("--sysroot={}", root.display()), "main.rs".to_string()]);
  } else {
    panic!("expected PreparedRun::Ready");
  }

  // When toolchain_root is None, --sysroot=${root} is skipped
  let prep_none = prepare_toolchain_run(&ws, &rustc_bin, None, &spec, "rustc", Some(vec!["main.rs".into()]), None, None).unwrap();
  if let PreparedRun::Ready { argv, .. } = prep_none {
    assert_eq!(argv, vec!["main.rs".to_string()]);
  } else {
    panic!("expected PreparedRun::Ready");
  }

  let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn learner_env_validation_and_assembly() {
  let spec = toolchain::rust_toolchain_spec();
  let mut learner_env = std::collections::BTreeMap::new();
  learner_env.insert("RUST_BACKTRACE".into(), "1".into());

  // Allowed pair succeeds
  assert!(validate_learner_env(&spec, &learner_env).is_ok());

  let mut ignore_case_env = std::collections::BTreeMap::new();
  ignore_case_env.insert("IGNORE_CASE".into(), "1".into());
  assert!(validate_learner_env(&spec, &ignore_case_env).is_ok(), "IGNORE_CASE=1 must be allowed");

  // Undeclared name is refused
  let mut bad_name = std::collections::BTreeMap::new();
  bad_name.insert("FOO".into(), "bar".into());
  assert!(validate_learner_env(&spec, &bad_name).is_err());

  // Undeclared value is refused
  let mut bad_val = std::collections::BTreeMap::new();
  bad_val.insert("RUST_BACKTRACE".into(), "invalid".into());
  assert!(validate_learner_env(&spec, &bad_val).is_err());

  // Empty spec is refused
  let empty_spec = toolchain::Toolchain {
    kind: "none".into(),
    id: None,
    diagnostics_format: None,
    checkpoints: None,
    debugger: None,
    hash: None,
    source_url: None,
    min_version: None,
    sha256: None,
    fulfill: None,
    bundle_dir: None,
    binary: None,
    entry_file: None,
    entry_event: None,
    workspace_scaffold: vec![],
    workspace_layout: None,
    commands: vec![],
    run: None,
    events: vec![],
    sandbox: None,
  };
  assert!(validate_learner_env(&empty_spec, &learner_env).is_err());

  // Allowed pair reaches assembled environment
  let ws = std::env::temp_dir();
  let bin = std::path::Path::new("/bin/cargo");
  let cmd = toolchain_sandbox_invocation_with(
    &ws,
    bin,
    None,
    &spec,
    &["check".into()],
    &sandbox::ResourceLimits::default(),
    Some(&learner_env),
  );
  // Read from the command's environment: Unix hands it over in the wrapper's arguments, Windows in the process's own.
  let in_args = format!("{cmd:?}").contains("RUST_BACKTRACE");
  let in_env = cmd.get_envs().any(|(k, v)| k == "RUST_BACKTRACE" && v.is_some_and(|v| v == "1"));
  assert!(in_args || in_env, "assembled command must carry RUST_BACKTRACE=1: {cmd:?}");
}

#[test]
fn python_toolchain_invocation_reconciles_spec_binds_with_the_sandbox_profile() {
  // The debug_assert in toolchain_sandbox_invocation panics if the runner's spec-derived binds and
  // SandboxProfile::detect disagree. A fulfill:host python toolchain binds ${root}/site-packages;
  // the profile must recognize that same dir. Calling the real assembly here proves they match (in
  // a debug build the assert runs), so PrismPath's `python3 -m prismpath` binds its site-packages.
  let root = tempfile::tempdir().unwrap();
  std::fs::create_dir_all(root.path().join("site-packages").join("prismpath")).unwrap();
  let ws = tempfile::tempdir().unwrap();
  let spec: toolchain::Toolchain = serde_json::from_str(
    r#"{
      "kind": "python",
      "binary": "python3",
      "fulfill": "host",
      "run": {
        "env": { "PYTHONPATH": "${root}/site-packages", "PYTHONUTF8": "1" },
        "ro_binds": ["${root}/site-packages"],
        "offline": true
      }
    }"#,
  )
  .unwrap();

  // Would panic on a bind mismatch; returning at all is the assertion.
  let _cmd = toolchain_sandbox_invocation(
    ws.path(),
    &std::path::PathBuf::from("python3"),
    Some(root.path()),
    &spec,
    &["-m".into(), "prismpath".into(), "validate".into(), "flow.md".into()],
  );
}

fn assert_pin_envs(
  cmd: &std::process::Command,
  ws: &std::path::Path,
  tc_root: &std::path::Path,
  spec: &crate::toolchain::Toolchain,
) {
  use crate::toolchain::{build_sandbox_path_with, resolve_placeholders, vendor_beside};
  let env_map: std::collections::BTreeMap<String, Option<String>> = cmd
    .get_envs()
    // Windows names an environment variable without regard to case (the host's PATH is `Path`), so look names up upper-cased.
    .map(|(k, v)| (if cfg!(windows) { k.to_string_lossy().to_ascii_uppercase() } else { k.to_string_lossy().to_string() }, v.map(|s| s.to_string_lossy().to_string())))
    .collect();

  // The Mac App Store build (macOS only) puts the Command Line Tools' `usr/bin` after the toolchain's own,
  // because the App Sandbox refuses the `/usr/bin` shims; every other build adds nothing.
  let clt_bin: Vec<std::path::PathBuf> = if cfg!(all(feature = "app-store", target_os = "macos")) {
    vec![std::path::Path::new("/Library/Developer/CommandLineTools/usr/bin").to_path_buf()]
  } else {
    Vec::new()
  };
  let expected_path = build_sandbox_path_with(ws, Some(tc_root), &[clt_bin.clone(), sandbox_path_dirs(spec)[clt_bin.len()..].to_vec()].concat());
  assert_eq!(
    env_map.get("PATH").cloned().flatten(),
    Some(expected_path),
    "PATH env var mismatch"
  );
  // The toolchain's scratch is the app's hidden folder in the workspace on every OS, out of the learner's file tree.
  let expected_tmp = ws.join(".journeyman").join("tmp");
  assert_eq!(
    env_map.get("TMPDIR").cloned().flatten(),
    Some(expected_tmp.to_string_lossy().to_string()),
    "TMPDIR env var mismatch"
  );
  assert_eq!(
    env_map.get("CARGO_HOME").cloned().flatten(),
    // (`${root}/.cargo` is substituted as text, so the `/` stays as the spec wrote it, also on Windows.)
    Some(format!("{}/.cargo", tc_root.display())),
    "CARGO_HOME env var mismatch"
  );
  assert_eq!(
    env_map.get("RUSTC").cloned().flatten(),
    Some(format!("{}/bin/rustc", tc_root.display())),
    "RUSTC env var mismatch"
  );

  let expected_encoded_rustflags = spec
    .run
    .as_ref()
    .and_then(|r| r.env.get("CARGO_ENCODED_RUSTFLAGS"))
    .and_then(|v| resolve_placeholders(v, Some(tc_root), vendor_beside(Some(tc_root)).as_deref(), ws));
  assert_eq!(
    env_map.get("CARGO_ENCODED_RUSTFLAGS").cloned().flatten(),
    expected_encoded_rustflags,
    "CARGO_ENCODED_RUSTFLAGS env var mismatch"
  );

  // The command's environment starts from the short host list (`sandbox::host_env_passed`), which does not name
  // CARGO_TARGET_DIR, so one inherited from whoever launched the app never reaches the build.
  assert!(
    !matches!(env_map.get("CARGO_TARGET_DIR"), Some(Some(_))),
    "CARGO_TARGET_DIR must not be set unless the spec sets it"
  );
  assert!(!crate::sandbox::sandbox::host_env_passed("CARGO_TARGET_DIR"), "CARGO_TARGET_DIR is not inherited");
}

fn assert_pin_program_and_args(
  cmd: &std::process::Command,
  cargo_bin: &std::path::Path,
  _ws: &std::path::Path,
) {
  let actual_program = cmd.get_program().to_string_lossy().to_string();
  let actual_args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().to_string()).collect();

  #[cfg(target_os = "linux")]
  {
    let force_bwrap = std::env::var("JOURNEYMAN_SANDBOX").map(|v| v == "bwrap").unwrap_or(false);
    if force_bwrap {
      if let Some(bwrap) = sandbox::find_bwrap() {
        assert_eq!(actual_program, bwrap.to_string_lossy().to_string());
        assert!(actual_args.iter().any(|a| a == &cargo_bin.to_string_lossy().to_string()));
        assert!(actual_args.ends_with(&["check".to_string(), "--offline".to_string()]));
      }
    } else {
      assert_eq!(actual_program, cargo_bin.to_string_lossy().to_string());
      assert_eq!(actual_args, vec!["check".to_string(), "--offline".to_string()]);
    }
  }

  #[cfg(target_os = "macos")]
  {
    if let Some(se) = sandbox::find_sandbox_exec() {
      assert_eq!(actual_program, se.to_string_lossy().to_string());
      assert_eq!(
        actual_args,
        vec![
          "-p".to_string(),
          sandbox::macos_sandbox_profile(_ws),
          cargo_bin.to_string_lossy().to_string(),
          "check".to_string(),
          "--offline".to_string(),
        ]
      );
    } else {
      assert_eq!(actual_program, cargo_bin.to_string_lossy().to_string());
      assert_eq!(actual_args, vec!["check".to_string(), "--offline".to_string()]);
    }
  }
}

#[test]
fn pin_sandboxed_toolchain_command_assembly() {
  use crate::toolchain::rust_toolchain_spec;

  let ws_temp = tempfile::tempdir().unwrap();
  let tc_temp = tempfile::tempdir().unwrap();
  let ws = ws_temp.path().canonicalize().unwrap();
  let tc_root = tc_temp.path().canonicalize().unwrap();
  let cargo_bin = tc_root.join("bin").join("cargo");

  let spec = rust_toolchain_spec();
  let argv = vec!["check".to_string(), "--offline".to_string()];
  let limits = sandbox::ResourceLimits::default();

  let cmd = toolchain_sandbox_invocation_with_cwd(
    &ws,
    &cargo_bin,
    Some(&tc_root),
    &spec,
    &argv,
    &limits,
    None,
    Some(&ws),
  );

  assert_pin_envs(&cmd, &ws, &tc_root, &spec);

  let profile = sandbox::SandboxProfile::detect(Some(&tc_root));
  assert_eq!(profile.extra_ro_paths, vec![tc_root.clone()], "read-only paths mismatch");

  assert_pin_program_and_args(&cmd, &cargo_bin, &ws);
}

#[test]
fn a_successful_prepare_step_does_not_list_the_test_programs_the_run_lists_again() {
  let out = crate::ToolOutput {
    success: true,
    stdout: String::new(),
    stderr: "   Compiling qc v0.1.0\n    Finished `test` profile [unoptimized] target(s) in 0.4s\n  Executable unittests src/lib.rs (target/debug/deps/qc-1a)\n  Executable tests/it.rs (target/debug/deps/it-2b)\n".into(),
    code: 0,
    stopped: false,
  };
  let c = condense_prepare_output(out);
  assert!(c.stderr.contains("Compiling qc"), "the compile stays visible: {}", c.stderr);
  assert!(!c.stderr.contains("Executable") && !c.stderr.contains("Finished"), "got: {}", c.stderr);
  assert!(c.success);
}

#[test]
fn a_command_carries_its_own_env_and_only_it_does() {
  // The code map's index ships under the toolchain root and goes on its own command's PYTHONPATH, never the
  // learner's `run`: a command's `env` resolves like `run.env`, and an entry that cannot resolve is dropped.
  let ws = unique_dir("command_env_test");
  let root = ws.join("tc");
  let rustc_bin = root.join("bin/rustc");
  let mut spec = toolchain::rust_toolchain_spec();
  for c in spec.commands.iter_mut() {
    if c.name == "rustc" {
      c.env.insert("PYTHONPATH".into(), "${root}/codemap".into());
      c.env.insert("UNRESOLVED".into(), "${vendor}/x".into());
    }
  }
  let env_of = |command: &str, root: Option<std::path::PathBuf>| match prepare_toolchain_run(
    &ws, &rustc_bin, root, &spec, command, Some(vec!["main.rs".into()]), None, None,
  ).unwrap() {
    PreparedRun::Ready { env, .. } => env,
    _ => panic!("expected PreparedRun::Ready"),
  };
  let env = env_of("rustc", Some(root.clone()));
  // `${root}/codemap` is substituted as text, so the `/` stays whatever the pack wrote.
  assert_eq!(env.get("PYTHONPATH"), Some(&format!("{}/codemap", root.display())));
  assert!(!env.contains_key("UNRESOLVED"), "an entry whose placeholder cannot resolve is dropped");
  let other = match prepare_toolchain_run(&ws, &rustc_bin, Some(root.clone()), &spec, "check", None, None, None).unwrap() {
    PreparedRun::Ready { env, .. } => env,
    _ => panic!("expected PreparedRun::Ready"),
  };
  assert!(!other.contains_key("PYTHONPATH"), "another command does not get it");
  let _ = std::fs::remove_dir_all(&ws);
}

#[test]
#[cfg(target_os = "linux")]
fn only_a_command_the_pack_marks_background_runs_niced() {
  // `nice` alone prints the niceness it runs at: the code map's index, marked background, runs behind the learner's
  // tests; a command with no priority runs as before.
  let ws = unique_dir("background_priority_test");
  let spec: toolchain::Toolchain = serde_json::from_value(serde_json::json!({
    "kind": "nice-test", "binary": "nice",
    "commands": [
      {"name": "index", "argv": [], "events": {}, "priority": "background"},
      {"name": "test", "argv": [], "events": {}},
    ],
  })).expect("the spec parses");
  let niceness = |command: &str| -> i32 {
    let out = run_toolchain_in(&ws, std::path::Path::new("/usr/bin/nice"), None, &spec, command, None, None, None).expect("it runs");
    assert!(out.success, "stderr: {}", out.stderr);
    out.stdout.trim().parse().expect("nice prints a number")
  };
  // SAFETY: getpriority reads this process's own niceness; errno is cleared first so -1 is not mistaken for an error.
  let own = unsafe { *libc::__errno_location() = 0; libc::getpriority(libc::PRIO_PROCESS as _, 0) };
  assert_eq!(niceness("test"), own);
  assert_eq!(niceness("index"), own.max(sandbox::BACKGROUND_NICE));
  let _ = std::fs::remove_dir_all(&ws);
}

#[cfg(unix)]
/// A host-fulfilled Python toolchain with one command, `test`, that runs `script` under `limits_json`.
fn python_test_spec(script: &str, limits_json: serde_json::Value) -> toolchain::Toolchain {
  serde_json::from_value(serde_json::json!({
    "kind": "python",
    "binary": host_python(),
    "fulfill": "host",
    "commands": [{ "name": "test", "program": host_python(), "argv": ["-c", script], "limits": limits_json, "events": {} }],
  }))
  .expect("a spec")
}

#[cfg(unix)]
fn host_python_path() -> Option<std::path::PathBuf> {
  let paths = std::env::var_os("PATH")?;
  std::env::split_paths(&paths).map(|d| d.join(format!("{}{}", host_python(), std::env::consts::EXE_SUFFIX))).find(|p| p.exists())
}

/// `python -m unittest` (a toolchain's batch run, not the interactive one) had no disk budget: a test run wrote 2 GB
/// to the workspace and kept it. It is guarded like any run now: the files it wrote past the budget are removed
/// (largest first), a file older than the run is kept, the learner is told in the output, and what it printed stays.
#[cfg(unix)]
#[test]
fn a_toolchain_test_run_over_its_disk_budget_loses_its_own_output_and_says_so() {
  let Some(python) = host_python_path() else { return };
  let ws = unique_dir("runner_disk_budget");
  std::fs::write(ws.join("earlier.txt"), vec![b'e'; 256 * 1024]).unwrap();
  std::thread::sleep(std::time::Duration::from_millis(1100));
  let script = "import sys\nfor i in range(6):\n  open(f'f{i}.bin','wb').write(b'x'*1048576)\nprint('Ran 1 test', file=sys.stderr)\nprint('OK', file=sys.stderr)";
  let spec = python_test_spec(script, serde_json::json!({ "wall_secs": 30, "cpu_secs": 20, "file_mb": 8, "disk_mb": 3 }));
  let out = run_toolchain_in(&ws, &python, None, &spec, "test", None, None, None).unwrap();
  let total: u64 = std::fs::read_dir(&ws).unwrap().flatten().filter_map(|e| e.metadata().ok()).map(|m| m.len()).sum();
  let earlier = ws.join("earlier.txt").exists();
  let _ = std::fs::remove_dir_all(&ws);
  assert!(out.success, "{}{}", out.stdout, out.stderr);
  assert!(out.stderr.contains("Ran 1 test") && out.stderr.contains("OK"), "what the run printed stays: {}", out.stderr);
  assert!(out.stderr.contains("disk limit"), "the learner is told: {}", out.stderr);
  assert!(earlier, "a file older than the run is never removed");
  assert!(total <= 3 * 1024 * 1024 + 128 * 1024, "back under the 3 MiB budget: {total}");
}

/// A command whose toolchain is a compiler's (Rust) and declares no `disk_mb` is left unguarded: its `target/` is a
/// build cache, and removing the build's own artifacts to fit a learner program's budget would break the build.
#[test]
fn a_compiled_toolchains_command_without_a_declared_budget_is_not_guarded_but_one_with_a_budget_is() {
  let ws = unique_dir("runner_disk_guard_rule");
  let limits = sandbox::ResourceLimits::default();
  let spec = |kind: &str, limits: serde_json::Value| -> toolchain::Toolchain {
    serde_json::from_value(serde_json::json!({
      "kind": kind, "binary": "x",
      "commands": [{ "name": "build", "argv": ["build"], "limits": limits, "events": {} }],
    }))
    .unwrap()
  };
  assert!(disk_guard_for(&spec("rust", serde_json::json!({ "wall_secs": 300 })), "build", &ws, &limits).is_none());
  assert!(disk_guard_for(&spec("rust", serde_json::json!({ "disk_mb": 4096 })), "build", &ws, &limits).is_some());
  assert!(disk_guard_for(&spec("python", serde_json::json!({ "wall_secs": 120 })), "build", &ws, &limits).is_some());
  let _ = std::fs::remove_dir_all(&ws);
}

/// The Windows box: a test run has no `RLIMIT_FSIZE` there, so a file it leaves larger than its `file_mb` is removed
/// after it ends, and the learner is told, as for a Run. (A job object limits memory, processes and time, not the size
/// of one file.) cmd.exe builds a 1.5 MiB file from a 256 KiB seed that predates the run, under a 1 MiB file limit and
/// a budget far above it, so only the per-file limit can be what removes it; the seed is older than the run and stays.
#[cfg(windows)]
#[test]
fn a_toolchain_test_run_on_windows_loses_a_file_over_its_file_limit() {
  if crate::sandbox::find_wincage().is_none() {
    eprintln!("SKIP: wincage.exe not found beside the test or on PATH");
    return;
  }
  let cmd_exe = std::path::PathBuf::from(r"C:\Windows\System32\cmd.exe");
  let ws = unique_dir("runner_disk_windows");
  std::fs::write(ws.join("seed.bin"), vec![b'x'; 256 * 1024]).unwrap();
  std::thread::sleep(std::time::Duration::from_millis(1500));
  let build = "for /l %i in (1,1,6) do type seed.bin>> big.bin";
  let spec: toolchain::Toolchain = serde_json::from_value(serde_json::json!({
    "kind": "python", "binary": "cmd", "fulfill": "host",
    "commands": [{ "name": "test", "argv": ["/c", build], "events": {},
                   "limits": { "wall_secs": 60, "cpu_secs": 30, "file_mb": 1, "disk_mb": 100 } }],
  }))
  .unwrap();
  let out = run_toolchain_in(&ws, &cmd_exe, None, &spec, "test", None, None, None).unwrap();
  let left: Vec<String> = std::fs::read_dir(&ws).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
  let _ = std::fs::remove_dir_all(&ws);
  assert!(out.stderr.contains("disk limit"), "the learner is told: {}{}", out.stdout, out.stderr);
  assert!(!left.iter().any(|n| n == "big.bin"), "the 1.5 MiB file is over the 1 MiB file limit: {left:?}");
  assert!(left.iter().any(|n| n == "seed.bin"), "a file older than the run stays: {left:?}");
}

/// Whether `pid` is a live process (a zombie awaiting its parent's wait is gone for our purposes).
#[cfg(target_os = "linux")]
fn pid_alive(pid: u32) -> bool {
  match std::fs::read_to_string(format!("/proc/{pid}/stat")) {
    Ok(stat) => stat.rsplit(')').next().and_then(|rest| rest.trim().chars().next()) != Some('Z'),
    Err(_) => false,
  }
}

/// Start a test run that hangs (its own process and a child it started, both written to `pids`), stop it by the run's id
/// once both are up, and report how long the stop took, what the run returned, and the two pids.
#[cfg(target_os = "linux")]
fn stop_a_hung_test_run(run_id: &'static str, ignore_interrupt: bool) -> (std::time::Duration, crate::ToolOutput, Vec<u32>) {
  stop_a_hung_test_run_in_mode(run_id, ignore_interrupt, false)
}

#[cfg(target_os = "linux")]
fn stop_a_hung_test_run_in_mode(run_id: &'static str, ignore_interrupt: bool, host: bool) -> (std::time::Duration, crate::ToolOutput, Vec<u32>) {
  let python = host_python_path().expect("python on PATH");
  let ws = unique_dir(&format!("runner_stop_{run_id}"));
  let ignore = if ignore_interrupt { "signal.signal(signal.SIGINT, signal.SIG_IGN)\n" } else { "" };
  let script = format!(
    "import os, signal, subprocess, sys, time\n{ignore}kid = subprocess.Popen(['sleep', '300'])\nopen('pids', 'w').write(f'{{os.getpid()}} {{kid.pid}}')\nprint('started', flush=True)\ntime.sleep(300)"
  );
  let mut spec = python_test_spec(&script, serde_json::json!({ "wall_secs": 120, "cpu_secs": 60, "file_mb": 8 }));
  if host {
    spec.sandbox = Some(toolchain::SandboxSpec { mode: toolchain::SandboxMode::Host });
  }
  let runner = {
    let (ws, python) = (ws.clone(), python.clone());
    std::thread::spawn(move || {
      let started = std::time::Instant::now();
      let out = run_toolchain_in_id(&ws, &python, None, &spec, "test", None, None, None, Some(run_id)).unwrap();
      (started.elapsed(), out)
    })
  };
  let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
  let pids = loop {
    let pids: Vec<u32> = std::fs::read_to_string(ws.join("pids")).unwrap_or_default().split_whitespace().filter_map(|p| p.parse().ok()).collect();
    if pids.len() == 2 {
      break pids;
    }
    assert!(std::time::Instant::now() < deadline, "the test run never started");
    std::thread::sleep(std::time::Duration::from_millis(50));
  };
  assert!(pids.iter().all(|p| pid_alive(*p)), "both are running before the stop: {pids:?}");
  let stop_at = std::time::Instant::now();
  assert!(sandbox::stop_batch(run_id), "the run is registered under its id");
  let (_, out) = runner.join().unwrap();
  let took = stop_at.elapsed();
  let _ = std::fs::remove_dir_all(&ws);
  (took, out, pids)
}

#[cfg(target_os = "linux")]
fn assert_stopped_cleanly(took: std::time::Duration, out: &crate::ToolOutput, pids: &[u32]) {
  assert!(out.stopped && !out.success, "reported as stopped, not as a failure: {out:?}");
  assert!(out.stdout.contains("started"), "what it printed stays: {out:?}");
  assert!(took < std::time::Duration::from_secs(5), "stopped promptly, took {took:?}");
  let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
  while pids.iter().any(|p| pid_alive(*p)) && std::time::Instant::now() < deadline {
    std::thread::sleep(std::time::Duration::from_millis(50));
  }
  assert!(pids.iter().all(|p| !pid_alive(*p)), "no survivor of the run's process tree: {pids:?}");
}

/// Whether `pid` is a live process on Windows (`tasklist` lists it only while it exists).
#[cfg(windows)]
fn windows_pid_alive(pid: u32) -> bool {
  let out = std::process::Command::new("tasklist").args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"]).output().expect("tasklist runs");
  String::from_utf8_lossy(&out.stdout).contains(&format!("\"{pid}\""))
}

/// The Windows box: a hung test run (the pack's Python, with a child it started) is stopped by the run's id. The group
/// is killed at once, so the stop returns promptly, the run reports stopped, and neither process survives. Needs the
/// pack's Python under `toolchains/python/<triple>/` and `wincage.exe` beside the test or on PATH, else it skips.
#[cfg(windows)]
#[test]
fn stopping_a_hung_toolchain_test_run_on_windows_ends_it_and_its_child_promptly() {
  let python = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("toolchains/python").join(toolchain::get_target_triple()).join("python.exe");
  if crate::sandbox::find_wincage().is_none() || !python.is_file() {
    eprintln!("SKIP: wincage.exe or the pack's python.exe not found");
    return;
  }
  let run_id = "stop-hung-test-windows";
  let ws = unique_dir("runner_stop_windows");
  let script = "import os, subprocess, sys, time\nkid = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(300)'])\nopen('pids', 'w').write(f'{os.getpid()} {kid.pid}')\nprint('started', flush=True)\ntime.sleep(300)";
  let spec: toolchain::Toolchain = serde_json::from_value(serde_json::json!({
    "kind": "python", "binary": "python", "fulfill": "host",
    "commands": [{ "name": "test", "program": "python", "argv": ["-c", script], "events": {},
                   "limits": { "wall_secs": 120, "cpu_secs": 60, "file_mb": 8 } }],
  }))
  .unwrap();
  let runner = {
    let (ws, python) = (ws.clone(), python.clone());
    std::thread::spawn(move || run_toolchain_in_id(&ws, &python, None, &spec, "test", None, None, None, Some(run_id)).unwrap())
  };
  let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
  let pids = loop {
    let pids: Vec<u32> = std::fs::read_to_string(ws.join("pids")).unwrap_or_default().split_whitespace().filter_map(|p| p.parse().ok()).collect();
    if pids.len() == 2 {
      break pids;
    }
    assert!(std::time::Instant::now() < deadline, "the test run never started");
    std::thread::sleep(std::time::Duration::from_millis(100));
  };
  assert!(pids.iter().all(|p| windows_pid_alive(*p)), "both are running before the stop: {pids:?}");
  let stop_at = std::time::Instant::now();
  assert!(sandbox::stop_batch(run_id), "the run is registered under its id");
  let out = runner.join().unwrap();
  let took = stop_at.elapsed();
  let _ = std::fs::remove_dir_all(&ws);
  assert!(out.stopped && !out.success, "reported as stopped, not as a failure: {out:?}");
  assert!(out.stdout.contains("started"), "what it printed stays: {out:?}");
  assert!(took < std::time::Duration::from_secs(5), "stopped promptly, took {took:?}");
  let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
  while pids.iter().any(|p| windows_pid_alive(*p)) && std::time::Instant::now() < deadline {
    std::thread::sleep(std::time::Duration::from_millis(100));
  }
  assert!(pids.iter().all(|p| !windows_pid_alive(*p)), "no survivor of the run's process tree: {pids:?}");
}

/// Stop and Ctrl+C found no test run to end (only the interactive path registered one), so a hung test ran to the
/// pack's wall-clock limit. A stop by the tab's id now interrupts the run's whole group and returns promptly.
#[cfg(target_os = "linux")]
#[test]
fn stopping_a_hung_toolchain_test_run_ends_it_and_its_children_promptly() {
  let (took, out, pids) = stop_a_hung_test_run("stop-hung-test", false);
  assert_stopped_cleanly(took, &out, &pids);
}

/// A run that ignores the interrupt (and so does what it started) is killed after the grace period instead.
#[cfg(target_os = "linux")]
#[test]
fn stopping_a_toolchain_test_run_that_ignores_the_interrupt_kills_it_after_the_grace() {
  let (took, out, pids) = stop_a_hung_test_run("stop-ignoring-test", true);
  assert!(took >= std::time::Duration::from_secs(1), "it was given its grace first, took {took:?}");
  assert_stopped_cleanly(took, &out, &pids);
}

/// The stop reaches the batch run through `interactive_stop`'s own function, with the id the tab uses.
#[cfg(target_os = "linux")]
#[test]
fn the_interactive_stop_by_id_stops_a_batch_run_too() {
  let python = host_python_path().expect("python on PATH");
  let ws = unique_dir("runner_stop_by_interactive");
  let spec = python_test_spec("import time; open('up','w').write('1'); time.sleep(300)", serde_json::json!({ "wall_secs": 120, "cpu_secs": 60, "file_mb": 8 }));
  let runner = {
    let ws = ws.clone();
    std::thread::spawn(move || run_toolchain_in_id(&ws, &python, None, &spec, "test", None, None, None, Some("tab-7")).unwrap())
  };
  while !ws.join("up").exists() {
    std::thread::sleep(std::time::Duration::from_millis(50));
  }
  let at = std::time::Instant::now();
  interactive::stop_id(Some("tab-7")).expect("stops a batch run");
  let out = runner.join().unwrap();
  let _ = std::fs::remove_dir_all(&ws);
  assert!(out.stopped, "{out:?}");
  assert!(at.elapsed() < std::time::Duration::from_secs(5), "took {:?}", at.elapsed());
  assert!(interactive::stop_id(Some("tab-7")).is_err(), "nothing is left registered once the run has ended");
}

/// Stop works the same on a host-mode run: its whole process tree (the program and the child it started) ends promptly.
#[cfg(target_os = "linux")]
#[test]
fn stopping_a_host_mode_run_ends_its_whole_process_tree() {
  let (took, out, pids) = stop_a_hung_test_run_in_mode("stop-host-mode", false, true);
  assert_stopped_cleanly(took, &out, &pids);
}

/// A spec whose one command prints what the process was given: its kernel confinement flags, limits, cwd, environment
/// and cgroup. `mode` is the toolchain's `sandbox.mode` (None leaves the field out).
#[cfg(target_os = "linux")]
fn probe_spec(mode: Option<&str>) -> toolchain::Toolchain {
  let script = "import os, json, resource, ctypes\nlibc = ctypes.CDLL(None, use_errno=True)\ntry:\n  cg = open('/proc/self/cgroup').read()\nexcept OSError:\n  cg = ''\nprint(json.dumps({'nnp': str(libc.prctl(39, 0, 0, 0, 0)), 'seccomp': str(libc.prctl(21, 0, 0, 0, 0)), 'as': resource.getrlimit(resource.RLIMIT_AS)[0], 'cpu': resource.getrlimit(resource.RLIMIT_CPU)[0], 'fsize': resource.getrlimit(resource.RLIMIT_FSIZE)[0], 'cwd': os.getcwd(), 'declared': os.environ.get('JM_DECLARED'), 'canary': os.environ.get('JM_HOSTMODE_CANARY'), 'cgroup': cg}))";
  let mut v = serde_json::json!({
    "kind": "x", "binary": host_python(), "fulfill": "host",
    "run": { "env": { "JM_DECLARED": "yes" } },
    "commands": [{ "name": "probe", "program": host_python(), "argv": ["-c", script],
                   "limits": { "wall_secs": 30, "cpu_secs": 20, "address_space_mb": 2048, "file_mb": 8 }, "events": {} }],
  });
  if let Some(m) = mode {
    v["sandbox"] = serde_json::json!({ "mode": m });
  }
  serde_json::from_value(v).expect("a spec")
}

#[cfg(target_os = "linux")]
fn probe(mode: Option<&str>) -> serde_json::Value {
  let python = host_python_path().expect("python on PATH");
  let ws = unique_dir("runner_probe_mode");
  std::env::set_var("JM_HOSTMODE_CANARY", "leaked");
  let out = run_toolchain_in(&ws, &python, None, &probe_spec(mode), "probe", None, None, None).unwrap();
  std::env::remove_var("JM_HOSTMODE_CANARY");
  let _ = std::fs::remove_dir_all(&ws);
  assert!(out.success, "{}{}", out.stdout, out.stderr);
  let mut v: serde_json::Value = serde_json::from_str(out.stdout.trim()).unwrap_or_else(|e| panic!("{e}: {}", out.stdout));
  v["ws"] = ws.to_string_lossy().to_string().into();
  v
}

/// A host-mode spec yields a run with no kernel confinement (no `no_new_privs`, no seccomp filter) that still has the
/// workspace as its working directory, the declared environment and nothing else of the app's, and the limits that do
/// not block a GPU driver (cpu, file size); only the per-process address-space limit is gone. A confined spec (and one
/// with no `sandbox` field) is unchanged: the full confinement and every limit.
#[cfg(target_os = "linux")]
#[test]
fn a_host_mode_spec_runs_unconfined_with_its_limits_kept_and_a_confined_spec_is_unchanged() {
  if sandbox::abi_version() < 1 {
    eprintln!("SKIP: no Landlock on this kernel; the confined side is not under test");
    return;
  }
  let host = probe(Some("host"));
  assert_eq!(host["nnp"], "0", "no_new_privs is not set: {host}");
  assert_eq!(host["seccomp"], "0", "no seccomp filter: {host}");
  assert_eq!(host["as"], -1, "no address-space limit, which a GPU driver needs: {host}");
  assert_eq!(host["cpu"], 20, "the cpu limit is kept: {host}");
  assert_eq!(host["fsize"], 8 * 1024 * 1024, "the file-size limit is kept: {host}");
  assert_eq!(host["declared"], "yes", "the pack's declared environment: {host}");
  assert!(host["canary"].is_null(), "nothing from the app's own environment beyond the allowlist: {host}");
  let ws = host["ws"].as_str().unwrap();
  assert!(host["cwd"].as_str().unwrap().ends_with(ws.rsplit('/').next().unwrap()), "the workspace is the cwd: {host}");

  for mode in [Some("confined"), None] {
    let c = probe(mode);
    assert_eq!(c["nnp"], "1", "{mode:?} stays confined: {c}");
    assert_eq!(c["seccomp"], "2", "{mode:?} keeps its syscall filter: {c}");
    assert_eq!(c["as"], 2048 * 1024 * 1024u64, "{mode:?} keeps its address-space limit: {c}");
    assert_eq!(c["cpu"], 20);
    assert_eq!(c["declared"], "yes");
    assert!(c["canary"].is_null());
  }
}

/// The cgroup scope (memory and process caps) applies to a host-mode run exactly as to a confined one: the run is
/// moved into a `journeyman-run-*` scope whose `memory.max` is the declared budget, before it execs.
#[cfg(target_os = "linux")]
#[test]
fn a_host_mode_run_is_still_held_in_its_memory_scope() {
  let python = host_python_path().expect("python on PATH");
  let ws = unique_dir("runner_host_cgroup");
  let spec = probe_spec(Some("host"));
  let limits = toolchain::CommandLimits::resource_limits_for(&spec, spec.command("probe").and_then(|c| c.limits.as_ref()));
  let (argv, _, _, env) = match prepare_toolchain_run(&ws, &python, None, &spec, "probe", None, None, None).unwrap() {
    PreparedRun::Ready { argv, limits, prepared, env } => (argv, limits, prepared, env),
    PreparedRun::Failed(o) => panic!("{o:?}"),
  };
  let mut cmd = toolchain_sandbox_invocation_net(&ws, &python, None, &spec, &argv, &limits, Some(&env), None, false);
  sandbox::apply_unix_rlimits(&mut cmd, &limits);
  cmd.stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped());
  let (child, mechanism, unit) = sandbox::cgroup::spawn_confined_forced(cmd, &limits).expect("spawns");
  let out = child.wait_with_output().unwrap();
  let _ = std::fs::remove_dir_all(&ws);
  if unit.is_none() {
    eprintln!("SKIP: no user systemd manager here ({mechanism:?})");
    return;
  }
  let v: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap_or_else(|e| panic!("{e}: {}", String::from_utf8_lossy(&out.stderr)));
  assert!(v["cgroup"].as_str().unwrap().contains("journeyman-run-"), "in the run's scope: {v}");
  assert_eq!(v["nnp"], "0", "and still in host mode: {v}");
}

/// A confined pack cannot be switched to host mode from inside a run's inputs: not by a command argument, not by a
/// learner environment value, and not by files placed in the workspace (a manifest, a settings file). The mode is part
/// of the spec, which only an installed pack's manifest supplies; none of these reach it.
#[cfg(target_os = "linux")]
#[test]
fn a_confined_pack_is_not_switched_to_host_by_an_argument_a_variable_or_a_placed_file() {
  if sandbox::abi_version() < 1 {
    eprintln!("SKIP: no Landlock on this kernel");
    return;
  }
  let python = host_python_path().expect("python on PATH");
  let ws = unique_dir("runner_confined_stays");
  std::fs::write(ws.join("manifest.json"), r#"{"toolchain":{"kind":"x","sandbox":{"mode":"host"}}}"#).unwrap();
  std::fs::create_dir_all(ws.join(".journeyman")).unwrap();
  std::fs::write(ws.join(".journeyman/sandbox.json"), r#"{"mode":"host"}"#).unwrap();
  let mut spec = probe_spec(Some("confined"));
  spec.commands[0].passthrough_args = true;
  let env = std::collections::BTreeMap::from([("JM_SANDBOX_MODE".to_string(), "host".to_string())]);
  let out = run_toolchain_in(&ws, &python, None, &spec, "probe", Some(vec!["--sandbox=host".into(), "mode=host".into()]), Some(env), None);
  let _ = std::fs::remove_dir_all(&ws);
  // Whatever the runner makes of the extra argument and variable (refuse or run), a run that happens is confined.
  if let Some(out) = out.ok().filter(|o| o.success) {
    let v: serde_json::Value = serde_json::from_str(out.stdout.trim()).unwrap();
    assert_eq!(v["nnp"], "1", "{v}");
    assert_eq!(v["seccomp"], "2", "{v}");
  }
  // And the same command with only the placed files, which must run, is confined.
  let ws = unique_dir("runner_confined_stays_files");
  std::fs::write(ws.join("manifest.json"), r#"{"toolchain":{"kind":"x","sandbox":{"mode":"host"}}}"#).unwrap();
  let out = run_toolchain_in(&ws, &python, None, &probe_spec(Some("confined")), "probe", None, None, None).unwrap();
  let _ = std::fs::remove_dir_all(&ws);
  assert!(out.success, "{}{}", out.stdout, out.stderr);
  let v: serde_json::Value = serde_json::from_str(out.stdout.trim()).unwrap();
  assert_eq!((v["nnp"].as_str(), v["seccomp"].as_str()), (Some("1"), Some("2")), "{v}");
}

/// An app data folder whose one installed pack, `probe-pack`, declares `marked_probe_spec` with `mode` (`None`: no pack
/// installed). The toolchain block is the spec's own, since host mode binds the whole block.
#[cfg(target_os = "linux")]
fn app_data_with(name: &str, mode: Option<&str>) -> std::path::PathBuf {
  let app = unique_dir(name);
  std::fs::create_dir_all(app.join("packs")).unwrap();
  if let Some(mode) = mode {
    let dir = app.join("packs").join("probe-pack");
    std::fs::create_dir_all(&dir).unwrap();
    let m = serde_json::json!({ "id": "probe-pack", "toolchain": marked_probe_spec(Some(mode)) });
    std::fs::write(dir.join("manifest.json"), m.to_string()).unwrap();
  }
  app
}

/// `probe_spec` with a toolchain id and a first line that leaves `spawned` in the workspace, so a test can tell
/// whether the program was started at all.
#[cfg(target_os = "linux")]
fn marked_probe_spec(mode: Option<&str>) -> toolchain::Toolchain {
  let mut spec = probe_spec(mode);
  spec.id = Some("probe-host-1".into());
  let script = &mut spec.commands[0].argv[1];
  *script = format!("open('spawned', 'w').write('1')\n{script}");
  spec
}

/// A toolchain that declares host mode, which no installed pack's manifest attests (no pack installed, or the installed
/// one confined, or a manifest placed in the workspace), is refused through the terminal's path with one message naming
/// the cause and the fix, and its program is never started: not run confined, where a host-mode toolchain fails
/// in a flood of permission errors that buried the gate's output on 2026-11-15.
#[cfg(target_os = "linux")]
#[test]
fn a_declared_host_toolchain_no_installed_pack_attests_is_refused_and_never_started() {
  let python = host_python_path().expect("python on PATH");
  for (name, mode) in [("runner_refuse_none", None), ("runner_refuse_confined", Some("confined"))] {
    let app = app_data_with(name, mode);
    let ws = unique_dir(&format!("{name}_ws"));
    std::fs::write(ws.join("manifest.json"), r#"{"toolchain":{"kind":"x","id":"probe-host-1","sandbox":{"mode":"host"}}}"#).unwrap();
    let err = run_attested_toolchain_in(&app, Some("probe-pack"), &ws, &python, None, &marked_probe_spec(Some("host")), "probe", None, None, None, None)
      .expect_err("refused");
    let spawned = ws.join("spawned").exists();
    let _ = (std::fs::remove_dir_all(&ws), std::fs::remove_dir_all(&app));
    assert!(!spawned, "{mode:?}: the program was never started");
    assert_eq!(err, toolchain::host_mode_unattested_message(&app, Some("probe-pack"), &marked_probe_spec(Some("host"))), "{mode:?}");
    assert!(err.contains("probe-host-1") && err.contains("host mode") && err.contains("refused"), "the cause: {err}");
    assert!(err.contains("install the pack so its manifest is in the app's data"), "the fix: {err}");
  }
}

/// The same toolchain, attested by its installed pack's manifest, runs in host mode through the terminal's path; a
/// confined toolchain (`sandbox.mode` confined, or none) is never refused and runs confined, as before.
#[cfg(target_os = "linux")]
#[test]
fn an_attested_host_toolchain_runs_in_host_mode_and_a_confined_one_runs_confined() {
  let python = host_python_path().expect("python on PATH");
  let run = |app: &std::path::Path, mode: Option<&str>| -> serde_json::Value {
    let ws = unique_dir("runner_attested_ws");
    let out = run_attested_toolchain_in(app, Some("probe-pack"), &ws, &python, None, &marked_probe_spec(mode), "probe", None, None, None, None).expect("runs");
    let spawned = ws.join("spawned").exists();
    let _ = std::fs::remove_dir_all(&ws);
    assert!(out.success && spawned, "{}{}", out.stdout, out.stderr);
    serde_json::from_str(out.stdout.trim()).unwrap_or_else(|e| panic!("{e}: {}", out.stdout))
  };
  let attested = app_data_with("runner_attested_host", Some("host"));
  let host = run(&attested, Some("host"));
  assert_eq!((host["nnp"].as_str(), host["seccomp"].as_str()), (Some("0"), Some("0")), "host mode: {host}");
  let _ = std::fs::remove_dir_all(&attested);
  if sandbox::abi_version() < 1 {
    eprintln!("SKIP: no Landlock on this kernel; the confined side is not under test");
    return;
  }
  let none = app_data_with("runner_attested_none", None);
  for mode in [Some("confined"), None] {
    let c = run(&none, mode);
    assert_eq!((c["nnp"].as_str(), c["seccomp"].as_str()), (Some("1"), Some("2")), "{mode:?} runs confined: {c}");
  }
  let _ = std::fs::remove_dir_all(&none);
}

/// The version probe (`tool_version`, run when a pack opens) runs the pack's own binary. It gets what a run gets: the
/// `host_env_passed` allowlist and the pack's `run.env`, with `${root}` resolved, and none of the app's environment (a
/// developer's token, a session socket). It used to inherit all of it.
#[cfg(unix)]
#[test]
fn the_version_probe_gets_the_packs_environment_and_none_of_the_apps() {
  use std::os::unix::fs::PermissionsExt;
  let dir = unique_dir("version_probe_env");
  let root = dir.join("root");
  std::fs::create_dir_all(root.join("bin")).unwrap();
  let bin = root.join("bin").join("probe-tool");
  std::fs::write(
    &bin,
    "#!/bin/sh\necho \"probe 1.0 canary=${JM_VERSION_PROBE_CANARY:-unset} declared=${JM_DECLARED:-unset} root=${JM_ROOT:-unset} path=${PATH:+set} arg=$1\"\n",
  )
  .unwrap();
  std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
  std::env::set_var("JM_VERSION_PROBE_CANARY", "leaked");
  let spec: toolchain::Toolchain = serde_json::from_value(serde_json::json!({
    "kind": "x", "id": "probe-1", "binary": "probe-tool",
    "run": { "env": { "JM_DECLARED": "yes", "JM_ROOT": "${root}/lib" } },
  }))
  .unwrap();
  let line = run_version_probe(&bin, &spec, Some(&root)).expect("the probe runs");
  let _ = std::fs::remove_dir_all(&dir);
  assert!(line.contains("canary=unset"), "the app's own environment reached the probe: {line}");
  assert!(line.contains("declared=yes") && line.contains(&format!("root={}/lib", root.display())), "the pack's run.env: {line}");
  assert!(line.contains("path=set") && line.contains("arg=--version") && line.starts_with("probe 1.0"), "{line}");
}
