//! The shell's mirror of the Rust pack's toolchain declaration, kept identical to the pack by a test, so the app can run Rust before any pack is placed.

use super::*;

/// The Rust toolchain as a `Toolchain` spec — the same env / binds / scaffold / command grammar
/// that used to be hardcoded here, now expressed as data so the generic runner drives it. When
/// Stage 4 moves the Rust toolchain into the rust-book pack this becomes the pack's declaration
/// verbatim; keeping it here for Stage 2 is what makes the refactor behavior-preserving.
pub fn rust_toolchain_spec() -> toolchain::Toolchain {
  use toolchain::{CommandEvents, RunSpec, ScaffoldFile, ToolchainCommand};
  // No `.exe` on Windows: the pack declares these paths once for every platform, and Windows resolves
  // an extensionless program path by appending `.exe` (proven by the sandbox tests on the Windows box,
  // which run through the pack's declaration). The drift gate requires the two to be identical.
  let rustc_rel = "${root}/bin/rustc";
  let rustdoc_rel = "${root}/bin/rustdoc";
  let mut env = std::collections::BTreeMap::new();
  // Best-effort offline (bwrap's netns is what actually blocks sockets; this makes cargo fail
  // clearly rather than hang). Progress frames + color are capture junk in a non-TTY pane.
  env.insert("CARGO_NET_OFFLINE".into(), "true".into());
  env.insert("CARGO_TERM_PROGRESS_WHEN".into(), "never".into());
  env.insert("CARGO_TERM_COLOR".into(), "never".into());
  // Each crate's lesson tests are one program (one test program per crate); run them one at a time, as separate
  // programs always ran, so the server tests (Ch 17, 21) never race for a port. (Kept in sync with the pack manifest.)
  env.insert("RUST_TEST_THREADS".into(), "1".into());
  // Only meaningful with a bundled toolchain; `${root}` makes these self-skip on a host cargo.
  env.insert("CARGO_HOME".into(), "${root}/.cargo".into());
  env.insert("RUSTUP_HOME".into(), "${root}/.rustup".into());
  env.insert("RUSTC".into(), rustc_rel.into());
  // rustdoc too: cargo runs it for doc tests, and a host rustdoc of another version cannot read the
  // bundled rustc's metadata (E0514).
  env.insert("RUSTDOC".into(), rustdoc_rel.into());
  // The bundled rustc auto-detected the wrong sysroot when its bundle directory was named after the
  // host triple (see BUNDLE_SYSROOT_SUBDIR, the root-cause fix); the pin stays for bundles placed in
  // the old layout, and is harmless in the new one. Pin it explicitly — but via
  // CARGO_ENCODED_RUSTFLAGS, NOT RUSTFLAGS. Cargo splits RUSTFLAGS on WHITESPACE, and once the
  // toolchain is auto-placed into a packaged app's cache the root lives under a spaced path
  // (~/Library/Application Support/…). `--sysroot <path with space>` then splits into a phantom
  // second input file ("error: multiple input filenames provided"). CARGO_ENCODED_RUSTFLAGS splits
  // ONLY on 0x1f, so a value with no separator is one intact flag — `--sysroot=<path>` survives the
  // space. (Kept in sync with the rust-book pack manifest, which declares the same env.)
  env.insert("CARGO_ENCODED_RUSTFLAGS".into(), "--sysroot=${root}".into());

  // A new learner's workspace starts empty apart from this config (kept in sync with the rust-book pack, whose
  // Act I delivers the company repository, the root Cargo.toml workspace and `receive`, with Ch 1-03 as starter
  // files, so Chapter 1 can follow the book with `rustc main.rs` first).
  let cargo_config = ScaffoldFile {
    path: ".cargo/config.toml".into(),
    // Rewritten every scaffold (the vendor path tracks the install location); self-skips via
    // `${vendor}` when no vendored sources are present, matching the old `if vendor.exists()`.
    content: "# Written by Journeyman. The book's dependencies resolve from the bundled, pinned\n\
              # sources below — the same `cargo add` / Cargo.toml steps you would run anywhere,\n\
              # resolved locally because this environment is offline by design.\n\
              [source.crates-io]\nreplace-with = \"vendored-sources\"\n\n\
              [source.vendored-sources]\ndirectory = \"${vendor}\"\n".into(),
    overwrite: true,
  };

  let ev = |rerun: &str, passed: &str, failed: &str| CommandEvents {
    rerun: Some(rerun.into()),
    passed: Some(passed.into()),
    failed: Some(failed.into()),
    ok: None,
    incomplete: None,
  };
  let cmd = |name: &str, passthrough: bool, events: CommandEvents| ToolchainCommand {
    name: name.into(),
    program: None,
    argv: vec![name.into()],
    passthrough_args: passthrough,
    events,
    flags: Default::default(),
    limits: None,
    prepare: None,
    success_pattern: None,
    stdout_artifacts: None, failed_artifacts: None, results_stream: None, match_args: None, aliases: None, bare_argv: None, loopback: false, env: std::collections::BTreeMap::new(), priority: Default::default(),
  };
  // The budget and option surface the rust-book pack declares, mirrored here because the native spec
  // must deep-equal the pack's (see `placed_rust_book_manifest_toolchain_equals_the_native_spec`).
  // Compiling a real dependency graph needs minutes on a floor-tier machine; the learner's program
  // itself keeps the tight default because `run` and `test` compile in a `prepare` step first.
  let build_limits = || {
    Some(toolchain::CommandLimits {
      // A cold `cargo` build's `target/` is legitimately large, so the aggregate disk budget is raised well above the
      // learner-program default (clamped to the ceiling); the per-file cap still applies.
      wall_secs: Some(300), cpu_secs: Some(120), address_space_mb: Some(3072), file_mb: Some(512), disk_mb: Some(4096), output_kb: None,
    })
  };
  let flags = |pairs: &[(&str, toolchain::FlagKind)]| -> std::collections::BTreeMap<String, toolchain::FlagKind> {
    pairs.iter().map(|(k, v)| (k.to_string(), *v)).collect()
  };
  use toolchain::FlagKind::{Switch, Value};
  let compile_flags = flags(&[
    ("-p", Value), ("--bin", Value), ("--release", Switch), ("--workspace", Switch), ("--lib", Switch), ("--tests", Switch),
  ]);
  let mut commands = vec![
    cmd("check", false, ev("cargo_check_rerun", "cargo_check_passed", "cargo_check_failed")),
    cmd("build", false, ev("cargo_build_rerun", "cargo_build_passed", "cargo_build_failed")),
    cmd("run", true, ev("cargo_run_rerun", "cargo_run_passed", "cargo_run_failed")),
    cmd("test", true, ev("cargo_test_rerun", "cargo_test_passed", "cargo_test_failed")),
  ];
  for c in commands.iter_mut() {
    match c.name.as_str() {
      "check" | "build" => {
        c.flags = compile_flags.clone();
        c.limits = build_limits();
      }
      "run" => {
        c.flags = flags(&[("-p", Value), ("--bin", Value), ("--release", Switch)]);
        c.prepare = Some(toolchain::PrepareStep { argv: vec!["build".into()], limits: build_limits(), skip_with_flags: vec![] });
      }
      "test" => {
        // Every test target runs even when one fails, so each passing acceptance gate is observed by
        // name: cargo otherwise stops at the first failing target and later gates go unseen.
        c.argv = vec!["test".into(), "--no-fail-fast".into()];
        c.flags = flags(&[
          ("-p", Value), ("--workspace", Switch), ("--release", Switch), ("--lib", Switch), ("--doc", Switch), ("--test", Value),
        ]);
        c.prepare = Some(toolchain::PrepareStep {
          argv: vec!["test".into(), "--no-run".into()], limits: build_limits(), skip_with_flags: vec!["--doc".into()],
        });
        c.limits = Some(toolchain::CommandLimits { wall_secs: Some(120), cpu_secs: Some(60), ..Default::default() });
        // A run that compiles but executes no test is not a pass, and each named acceptance gate that
        // passed is observed by name (as the pack declares).
        c.events.incomplete = Some("cargo_test_incomplete".into());
        c.success_pattern = Some(r"test result: ok\. [1-9]".into());
        c.stdout_artifacts = Some(
          r"^test (?:\S+ - )?(?:\S+::)*(gate_\w+)(?: \(line \d+\))?(?: - compile fail)? \.\.\. ok$".into(),
        );
      }
      _ => {}
    }
  }
  let learner_env = std::collections::BTreeMap::from([
    ("RUST_BACKTRACE".into(), vec!["0".into(), "1".into(), "full".into()]),
    ("IGNORE_CASE".into(), vec!["1".into()]),
  ]);
  toolchain::Toolchain {
    kind: "rust".into(),
    id: Some("rust-1.97.0".into()),
    diagnostics_format: Some("rustc".into()),
    checkpoints: Some("jm-checkpoint/1".into()),
    debugger: Some("lldb-dap".into()),
    hash: None,
    source_url: Some("https://www.rust-lang.org/tools/install".into()),
    min_version: Some("1.85.0".into()),
    sha256: None,
    fulfill: Some("bundled".into()),
    bundle_dir: Some("toolchain".into()),
    binary: Some("cargo".into()),
    entry_file: Some("receive/src/main.rs".into()),
    entry_event: Some("main_rs_opened".into()),
    workspace_scaffold: vec![cargo_config],
    workspace_layout: Some("portfolio-2".into()),
    commands: {
      let cmd_ok = |name: &str, fl, ok: &str, failed: &str| ToolchainCommand {
        name: name.into(), program: None, argv: vec![name.into()], passthrough_args: false,
        events: CommandEvents { rerun: None, passed: None, failed: Some(failed.into()), ok: Some(ok.into()), incomplete: None },
        flags: fl, limits: None, prepare: None, success_pattern: None, stdout_artifacts: None, failed_artifacts: None, results_stream: None, match_args: None, aliases: None, bare_argv: None, loopback: false, env: std::collections::BTreeMap::new(), priority: Default::default(),
      };
      commands.into_iter().chain([
        cmd_ok("add", Default::default(), "cargo_add_ok", "cargo_add_failed"),
        cmd_ok("new", flags(&[("--bin", Switch), ("--lib", Switch), ("--vcs", Value)]), "cargo_new_ok", "cargo_new_failed"),
        ToolchainCommand {
          name: "install".into(), program: None, argv: vec!["install".into()], passthrough_args: false,
          events: CommandEvents { rerun: None, passed: None, failed: Some("cargo_install_failed".into()), ok: Some("cargo_install_ok".into()), incomplete: None },
          flags: flags(&[("--path", Value), ("--force", Switch)]), limits: build_limits(), prepare: None,
          success_pattern: None, stdout_artifacts: None, failed_artifacts: None, results_stream: None, match_args: None, aliases: None, bare_argv: None, loopback: false, env: std::collections::BTreeMap::new(), priority: Default::default(),
        },
      // The book's tooling chapter (Appendix D): rustfmt, clippy, rustfix, and rustdoc, with the same
      // budget and option surface as `check`, as the pack declares them.
      {
        let mut c = cmd("fmt", false, ev("cargo_fmt_rerun", "cargo_fmt_passed", "cargo_fmt_failed"));
        c.flags = flags(&[("--check", Switch), ("-p", Value)]);
        c.limits = build_limits();
        c
      },
      {
        let mut c = cmd("clippy", false, ev("cargo_clippy_rerun", "cargo_clippy_passed", "cargo_clippy_failed"));
        c.flags = flags(&[("-p", Value), ("--workspace", Switch), ("--fix", Switch)]);
        c.limits = build_limits();
        c
      },
      {
        let mut c = cmd("fix", false, ev("cargo_fix_rerun", "cargo_fix_passed", "cargo_fix_failed"));
        c.flags = flags(&[("-p", Value), ("--allow-dirty", Switch)]);
        c.limits = build_limits();
        c
      },
      {
        let mut c = cmd("doc", false, ev("cargo_doc_rerun", "cargo_doc_passed", "cargo_doc_failed"));
        c.flags = flags(&[("-p", Value), ("--no-deps", Switch)]);
        c.limits = build_limits();
        c
      },
      ToolchainCommand {
        name: "rustc".into(),
        program: Some("rustc".into()),
        argv: vec!["--sysroot=${root}".into()],
        passthrough_args: true,
        events: CommandEvents {
          rerun: None,
          passed: None,
          failed: Some("rustc_failed".into()),
          ok: Some("rustc_ok".into()),
          incomplete: None,
        },
        flags: Default::default(),
        limits: None,
        prepare: None,
        success_pattern: None,
        stdout_artifacts: None, failed_artifacts: None, results_stream: None, match_args: None, aliases: None, bare_argv: None, loopback: false, env: std::collections::BTreeMap::new(), priority: Default::default(),
      },
    ]).collect()
    },
    run: Some(RunSpec { env, learner_env, ro_binds: vec!["${vendor}".into()] }),
    events: vec![
      "rustup_install_invoked".into(),
      "rustc_version_checked".into(),
      "cargo_version_checked".into(),
      "program_run_ok".into(),
      "program_run_failed".into(),
    ],
    sandbox: None,
  }
}
