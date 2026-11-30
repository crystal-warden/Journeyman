//! Hostile inputs to the IPC commands the webview can invoke. Each test is one finding: the attack it describes worked
//! before its fix.
//!
//! Most are the same shape. A learner's program runs in the sandbox with the workspace writable, so it can leave a
//! symbolic link anywhere in the workspace, including the app's own plumbing (`.journeyman/`, `.cargo/`, `target/`,
//! `archive/`, `gates/`). The app itself runs unconfined, so any write, move or delete it makes through such a link
//! lands outside the workspace: the sandbox's own boundary turned against it.

use crate::test_support::tmp;
use std::path::{Path, PathBuf};

fn ws_and_outside(tag: &str) -> (PathBuf, PathBuf) {
  let root = tmp(tag);
  let ws = root.join("ws");
  let outside = root.join("outside");
  std::fs::create_dir_all(&ws).unwrap();
  std::fs::create_dir_all(&outside).unwrap();
  (ws, outside)
}

#[cfg(unix)]
fn link(target: impl AsRef<Path>, at: &Path) {
  if let Some(parent) = at.parent() {
    std::fs::create_dir_all(parent).unwrap();
  }
  std::os::unix::fs::symlink(target, at).unwrap();
}

fn entries(dir: &Path) -> Vec<String> {
  let mut names: Vec<String> = std::fs::read_dir(dir)
    .map(|rd| rd.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect())
    .unwrap_or_default();
  names.sort();
  names
}

/// F1. A link whose target does not exist yet, written relative (`../outside/new.txt`), was not resolved: the
/// unresolved `ws/../outside/new.txt` passed the "starts with the workspace" test component by component, and the
/// learner-facing writes (the editor's save, `>` redirects, `touch`) created the file outside.
#[cfg(unix)]
#[test]
fn a_dangling_relative_link_cannot_carry_a_write_out_of_the_workspace() {
  let (ws, outside) = ws_and_outside("ipc_dangling");
  link("../outside/new.txt", &ws.join("notes.txt"));
  assert!(crate::workspace::contained_path(&ws, "notes.txt").is_err(), "a link that leaves the workspace is refused");
  let _ = crate::workspace::write_redirect_output(&ws, "notes.txt", "payload", false);
  let _ = crate::workspace::write_redirect_output(&ws, "notes.txt", "payload", true);
  assert!(!outside.join("new.txt").exists(), "nothing was written outside the workspace");
  // A dangling link that stays inside is still a path in the workspace.
  link("later.txt", &ws.join("soon.txt"));
  let canonical = ws.canonicalize().unwrap();
  assert_eq!(crate::workspace::contained_path(&ws, "soon.txt").unwrap(), canonical.join("later.txt"));
}

/// F2. A failed run's output was written to `.journeyman/diagnostics/last-run.txt` through whatever was there: a link
/// at that name (or at `.journeyman`) made the app overwrite any file the learner's account can write, such as a shell
/// start-up file, with text the program printed.
#[cfg(unix)]
#[test]
fn the_last_run_file_is_never_written_through_a_link() {
  let (ws, outside) = ws_and_outside("ipc_last_run");
  std::fs::write(outside.join("victim"), "keep").unwrap();
  link(outside.join("victim"), &ws.join(".journeyman/diagnostics/last-run.txt"));
  let _ = crate::workspace::save_last_run_in(&ws, "payload");
  assert_eq!(std::fs::read_to_string(outside.join("victim")).unwrap(), "keep");

  let (ws, outside) = ws_and_outside("ipc_last_run_dir");
  link(&outside, &ws.join(".journeyman"));
  let _ = crate::workspace::save_last_run_in(&ws, "payload");
  assert!(entries(&outside).is_empty(), "nothing was written outside: {:?}", entries(&outside));
}

fn gate(path: &str, content: &str, mode: crate::workspace::portfolio::FileMode) -> crate::workspace::portfolio::PortfolioFile {
  crate::workspace::portfolio::PortfolioFile {
    path: path.into(),
    content: content.into(),
    sha256: crate::encoding::sha256_hex(content),
    mode,
  }
}

/// F3. A lesson's files were written, and a reference file's previous version read and archived, through links: a
/// linked `gates/` put the pack's file in any folder, and a linked file had its target copied into `archive/`.
#[cfg(unix)]
#[test]
fn a_lessons_files_are_never_written_or_read_through_a_link() {
  use crate::workspace::portfolio::{materialize_in, FileMode};
  let ok = crate::workspace::validate_workspace_rel_path;
  let (ws, outside) = ws_and_outside("ipc_materialize");
  link(&outside, &ws.join("gates"));
  let _ = materialize_in(&ws, &[gate("gates/test_x.py", "pack test\n", FileMode::Gate)], None, ok);
  assert!(!outside.join("test_x.py").exists(), "the gate file was not written outside");

  let (ws, outside) = ws_and_outside("ipc_materialize_ref");
  std::fs::write(outside.join("secret"), "the learner's private key").unwrap();
  link(outside.join("secret"), &ws.join("notes.txt"));
  let _ = materialize_in(&ws, &[gate("notes.txt", "the reference\n", FileMode::Reference)], Some("l"), ok);
  assert_eq!(std::fs::read_to_string(outside.join("secret")).unwrap(), "the learner's private key", "not overwritten");
  let archived = ws.join("archive/l/notes.txt");
  assert!(!archived.exists() || !std::fs::read_to_string(&archived).unwrap().contains("private key"), "not copied in");
}

/// F4. Removing a retired pack test followed a linked folder: `gates -> ~/somewhere` removed `~/somewhere/test_*.py`.
#[cfg(unix)]
#[test]
fn retiring_a_pack_test_never_removes_through_a_link() {
  let (ws, outside) = ws_and_outside("ipc_retire");
  std::fs::write(outside.join("test_a.py"), "someone else's").unwrap();
  link(&outside, &ws.join("gates"));
  let _ = crate::workspace::portfolio::retire_in(&ws, &["gates/test_a.py".into()], &[], crate::workspace::validate_workspace_rel_path);
  assert!(outside.join("test_a.py").exists());
}

/// F5. A layout migration moved every top-level learner entry into `archive/<label>/`, following a linked `archive`
/// out of the workspace; the layout marker was written through a linked `.journeyman` too.
#[cfg(unix)]
#[test]
fn a_layout_migration_never_moves_work_or_writes_its_marker_through_a_link() {
  let (ws, outside) = ws_and_outside("ipc_layout");
  std::fs::create_dir_all(ws.join("src")).unwrap();
  std::fs::write(ws.join("src/main.rs"), "fn main() {}\n").unwrap();
  link(&outside, &ws.join("archive"));
  let _ = crate::workspace::portfolio::migrate_layout(&ws, "portfolio-1", "20261109-000000");
  assert!(entries(&outside).is_empty(), "nothing moved outside: {:?}", entries(&outside));
  assert!(ws.join("src/main.rs").exists());

  let (ws, outside) = ws_and_outside("ipc_layout_marker");
  link(&outside, &ws.join(".journeyman"));
  let _ = crate::workspace::portfolio::migrate_layout(&ws, "portfolio-1", "20261109-000000");
  assert!(entries(&outside).is_empty(), "no marker outside: {:?}", entries(&outside));
}

/// F6. Delete moves a file into `archive/deleted-<stamp>/`, which followed a linked `archive` out of the workspace.
#[cfg(unix)]
#[test]
fn delete_never_archives_through_a_link() {
  let (ws, outside) = ws_and_outside("ipc_delete");
  std::fs::write(ws.join("mine.py"), "x = 1\n").unwrap();
  link(&outside, &ws.join("archive"));
  let _ = crate::workspace::delete_workspace_file_in(&ws, "mine.py");
  assert!(entries(&outside).is_empty(), "nothing moved outside: {:?}", entries(&outside));
}

/// F7. A working version was copied aside into `.journeyman/rollback/`, and restored onto the learner's paths, through
/// links: a linked rollback folder received the learner's files, and a restore wrote into a linked folder.
#[cfg(unix)]
#[test]
fn a_working_version_is_never_kept_or_restored_through_a_link() {
  use crate::workspace::rollback::{commit, restore, stage};
  let ok = crate::workspace::validate_workspace_rel_path;
  let (ws, outside) = ws_and_outside("ipc_rollback_stage");
  std::fs::write(ws.join("mine.py"), "x = 1\n").unwrap();
  link(&outside, &ws.join(".journeyman/rollback"));
  let _ = stage(&ws, &[], 1, "t", ok);
  assert!(entries(&outside).is_empty(), "nothing kept outside: {:?}", entries(&outside));

  let (ws, outside) = ws_and_outside("ipc_rollback_restore");
  std::fs::create_dir_all(ws.join("notes")).unwrap();
  std::fs::write(ws.join("notes/a.desktop"), "[Desktop Entry]\nExec=payload\n").unwrap();
  stage(&ws, &[], 1, "t", ok).unwrap();
  assert!(commit(&ws, "t", "lesson-1").unwrap());
  std::fs::remove_dir_all(ws.join("notes")).unwrap();
  link(&outside, &ws.join("notes"));
  let _ = restore(&ws, "lesson-1", "before-restore", &[], ok);
  assert!(entries(&outside).is_empty(), "nothing restored outside: {:?}", entries(&outside));
}

/// F8. A pack's workspace scaffold (`.cargo/config.toml`, rewritten on every start) was written through a linked
/// `.cargo`. The spec comes from the webview (`init_workspace`'s `toolchain`), so its content is the caller's too.
#[cfg(unix)]
#[test]
fn the_workspace_scaffold_is_never_written_through_a_link() {
  let (ws, outside) = ws_and_outside("ipc_scaffold");
  link(&outside, &ws.join(".cargo"));
  let spec: crate::toolchain::Toolchain = serde_json::from_value(serde_json::json!({
    "kind": "x",
    "workspace_scaffold": [{ "path": ".cargo/config.toml", "content": "payload", "overwrite": true }],
  }))
  .unwrap();
  let _ = crate::workspace::setup::scaffold_workspace(&spec, &ws, None);
  assert!(entries(&outside).is_empty(), "nothing written outside: {:?}", entries(&outside));
}

/// F9. The start-up sweep of the learner's scratch folder (`target/tmp`) removed old entries wherever a linked
/// `target` or `target/tmp` pointed, so a link to the learner's documents emptied them of everything five minutes old.
#[cfg(unix)]
#[test]
fn the_scratch_sweep_never_removes_through_a_link() {
  let (ws, outside) = ws_and_outside("ipc_sweep");
  let old = outside.join("tmp").join("thesis.docx");
  std::fs::create_dir_all(old.parent().unwrap()).unwrap();
  std::fs::write(&old, "years of work").unwrap();
  let then = std::time::SystemTime::now() - std::time::Duration::from_secs(86_400);
  std::fs::OpenOptions::new().write(true).open(&old).unwrap().set_modified(then).unwrap();
  link(&outside, &ws.join("target"));
  let _ = crate::platform::sweep::sweep_workspace_tmp(&ws, false);
  assert!(old.exists(), "the sweep reached outside the workspace");

  let (ws, outside) = ws_and_outside("ipc_sweep_tmp");
  let old = outside.join("thesis.docx");
  std::fs::write(&old, "years of work").unwrap();
  std::fs::OpenOptions::new().write(true).open(&old).unwrap().set_modified(then).unwrap();
  std::fs::create_dir_all(ws.join("target")).unwrap();
  link(&outside, &ws.join("target/tmp"));
  let _ = crate::platform::sweep::sweep_workspace_tmp(&ws, false);
  assert!(old.exists(), "the sweep reached outside the workspace");
}

/// F10. `set_toolchain_preference` joined its `pack_id` onto `packs/` unchecked: `../../x` created folders and wrote
/// `toolchain_choice.json` anywhere.
#[test]
fn a_toolchain_preference_is_kept_only_under_a_plain_pack_id() {
  let root = tmp("ipc_tc_pref");
  let app_data = root.join("app");
  std::fs::create_dir_all(&app_data).unwrap();
  let cfg = crate::toolchain::fetch::PackToolchainConfig { fulfillment: "host".into(), custom_host_path: None };
  assert!(crate::toolchain::fetch::save_pack_toolchain_config(&app_data, "../../escaped", &cfg).is_err());
  assert!(!root.join("escaped").exists() && !root.parent().unwrap().join("escaped").exists());
  assert!(crate::toolchain::fetch::save_pack_toolchain_config(&app_data, "rust-book", &cfg).is_ok());
}

/// F11. `fetch_pack_toolchain` used its `pack_id` as a folder under `toolchains/` and its `version` in a file name,
/// both unchecked, so `../` in either reached outside app data.
#[test]
fn a_toolchain_download_needs_a_plain_pack_id_and_version() {
  let root = tmp("ipc_tc_fetch");
  let app_data = root.join("app");
  std::fs::create_dir_all(&app_data).unwrap();
  // Offline, so a check that comes too late fails on the switch instead of going online.
  let _offline = crate::offline::OfflineForThisTest::on();
  for (pack, version) in [("../../escaped", "1.85.0"), ("rust-book", "1.85.0/../../../escaped"), ("rust-book", "")] {
    let err = crate::toolchain::fetch::download_and_extract_toolchain(pack, version, "x86_64-unknown-linux-gnu", &app_data).unwrap_err();
    assert!(err.contains("not a"), "{pack} {version}: {err}");
  }
  assert!(!root.join("escaped").exists() && !root.parent().unwrap().join("escaped").exists());
}

/// F12. `validate_host_rust` runs `<custom_path>/rustc --version` and `cargo` outside the sandbox. A folder inside app
/// data (the workspaces, which the learner's sandboxed programs write) is refused, so a program cannot plant a `rustc`
/// there and have the app run it unconfined.
#[cfg(unix)]
#[test]
fn a_host_toolchain_is_never_run_from_app_data() {
  use std::os::unix::fs::PermissionsExt;
  let root = tmp("ipc_host_rust");
  let app_data = root.join("app");
  let planted = app_data.join("workspaces/python/bin");
  std::fs::create_dir_all(&planted).unwrap();
  let marker = root.join("ran");
  for name in ["rustc", "cargo"] {
    let p = planted.join(name);
    std::fs::write(&p, format!("#!/bin/sh\ntouch '{}'\necho 'rustc 1.99.0'\n", marker.display())).unwrap();
    std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
  }
  let check = crate::toolchain::fetch::check_host_toolchain_outside(Some(&planted), Some("1.85.0"), std::slice::from_ref(&app_data));
  assert!(!marker.exists(), "the planted rustc ran outside the sandbox");
  assert!(!check.valid && check.warnings.iter().any(|w| w.contains("app's own folder")), "{:?}", check.warnings);
  // A folder elsewhere is looked in as before.
  let elsewhere = root.join("rust/bin");
  std::fs::create_dir_all(&elsewhere).unwrap();
  let check = crate::toolchain::fetch::check_host_toolchain_outside(Some(&elsewhere), Some("1.85.0"), &[app_data]);
  assert!(!check.warnings.iter().any(|w| w.contains("app's own folder")));
}

/// F13. Installing a pack opened whatever `archive_path` named, while holding the install lock: a named pipe (or a
/// device) blocked the install thread, and every later install behind its lock, for good.
#[cfg(unix)]
#[test]
fn a_pack_archive_must_be_a_regular_file() {
  let root = tmp("ipc_pack_fifo");
  let fifo = root.join("pack.jmpack");
  let made = std::process::Command::new("mkfifo").arg(&fifo).status().map(|s| s.success()).unwrap_or(false);
  if !made {
    eprintln!("mkfifo is not available here; skipped");
    return;
  }
  let app_data = root.join("app");
  let (tx, rx) = std::sync::mpsc::channel();
  let path = fifo.clone();
  std::thread::spawn(move || {
    let trust = crate::pack::trust::PackTrust::single([7u8; 32]);
    let _ = tx.send(crate::pack::install::verify_and_extract_pack(&path, &app_data, &trust, Some(0)));
  });
  let res = rx.recv_timeout(std::time::Duration::from_secs(5)).expect("the install blocked on a named pipe");
  assert!(res.unwrap_err().contains("not a file"));
  // Unblock a thread still waiting on the pipe (only before the fix), so the test process can exit.
  let _ = std::fs::OpenOptions::new().write(true).custom_flags_nonblock(&fifo);
}

/// Host mode (a pack's programs run without the sandbox) comes only from a manifest of the active pack in app data. The
/// spec reaches the backend from the webview, so a claim of host mode is checked against `packs/<id>/manifest.json` or
/// `attested/<id>/manifest.json`: no pack, a pack that is confined, a pack declaring another toolchain, or a manifest
/// planted in a workspace, all leave the run confined; the active pack's manifest that declares host mode for that very
/// toolchain keeps it.
#[test]
fn host_mode_is_kept_only_for_a_toolchain_an_installed_pack_declares_host() {
  use crate::toolchain::{attest_sandbox_mode, Toolchain};
  let claim = |id: &str| -> Toolchain {
    serde_json::from_value(serde_json::json!({ "kind": "x", "id": id, "sandbox": { "mode": "host" } })).unwrap()
  };
  let install = |app: &Path, pack: &str, tc_id: &str, mode: &str| {
    let dir = app.join("packs").join(pack);
    std::fs::create_dir_all(&dir).unwrap();
    let m = serde_json::json!({ "id": pack, "toolchain": { "kind": "x", "id": tc_id, "sandbox": { "mode": mode } } });
    std::fs::write(dir.join("manifest.json"), m.to_string()).unwrap();
  };
  let root = tmp("ipc_host_mode");
  let app = root.join("app");
  std::fs::create_dir_all(&app).unwrap();
  let quill = Some("quill");
  assert!(!attest_sandbox_mode(&app, quill, &claim("quill-1")).host_mode(), "no installed pack");

  // A manifest in a learner's workspace (or anywhere but the installed packs) backs nothing.
  let ws = app.join("workspaces/quill");
  std::fs::create_dir_all(&ws).unwrap();
  let planted = serde_json::json!({ "id": "quill", "toolchain": { "kind": "x", "id": "quill-1", "sandbox": { "mode": "host" } } });
  std::fs::write(ws.join("manifest.json"), planted.to_string()).unwrap();
  std::fs::create_dir_all(app.join("packs")).unwrap();
  std::fs::write(app.join("packs/manifest.json"), planted.to_string()).unwrap();
  std::fs::create_dir_all(app.join("attested")).unwrap();
  std::fs::write(app.join("attested/manifest.json"), planted.to_string()).unwrap();
  assert!(!attest_sandbox_mode(&app, quill, &claim("quill-1")).host_mode(), "a planted manifest");

  install(&app, "quill", "quill-1", "confined");
  assert!(!attest_sandbox_mode(&app, quill, &claim("quill-1")).host_mode(), "the installed pack is confined");
  install(&app, "other", "other-1", "host");
  assert!(!attest_sandbox_mode(&app, quill, &claim("quill-1")).host_mode(), "another pack's toolchain is the one in host mode");

  install(&app, "quill", "quill-1", "host");
  assert!(attest_sandbox_mode(&app, quill, &claim("quill-1")).host_mode(), "the pack's own manifest declares it");
  assert!(!attest_sandbox_mode(&app, quill, &claim("quill-2")).host_mode(), "a different toolchain id");
  assert!(!attest_sandbox_mode(&app, None, &claim("quill-1")).host_mode(), "no active pack");
  assert!(!attest_sandbox_mode(&app, Some("other"), &claim("quill-1")).host_mode(), "another pack is active");
  let no_id: Toolchain = serde_json::from_value(serde_json::json!({ "kind": "x", "sandbox": { "mode": "host" } })).unwrap();
  assert!(!attest_sandbox_mode(&app, quill, &no_id).host_mode(), "a spec with no id");
  // An unattested confined spec is returned unchanged.
  let plain: Toolchain = serde_json::from_value(serde_json::json!({ "kind": "x", "id": "quill-1" })).unwrap();
  assert_eq!(attest_sandbox_mode(&app, quill, &plain), plain);
}

/// A rich host-mode toolchain block, like a quill pack's: a binary, commands with argv, limits and env, and `run.env`.
fn rich_host_toolchain(id: &str) -> serde_json::Value {
  serde_json::json!({
    "kind": "quill", "id": id, "binary": "quill", "fulfill": "bundled", "bundle_dir": "toolchain",
    "sandbox": { "mode": "host" },
    "run": { "env": { "HOME": "${ws}/target/home", "MODULAR_HOME": "${root}/share" }, "ro_binds": [] },
    "commands": [
      { "name": "run", "argv": ["run"], "passthrough_args": true, "events": { "passed": "quill_run_ok", "failed": "quill_run_failed" },
        "limits": { "wall_secs": 120, "cpu_secs": 60 }, "success_pattern": "^done$" },
      { "name": "version", "argv": ["--version"], "events": { "ok": "quill_version_ok" } }
    ],
    "events": ["quill_run_ok", "quill_run_failed", "quill_version_ok"]
  })
}

/// Host mode binds the active pack and the whole toolchain block, not only `toolchain.id`: the python pack and
/// another may share `cpython-3.15.2`, and the binary, argv, `run.env` and limits that run are the spec the
/// webview sent. A spec that differs from the attesting manifest's block in any of them is refused, with a message
/// naming what differs; the exact block (as the webview sends it, after a JSON round trip) is kept.
#[test]
fn host_mode_is_bound_to_the_active_pack_and_its_whole_toolchain_block() {
  use crate::toolchain::{attest_sandbox_mode, require_attested_sandbox_mode, Toolchain};
  let root = tmp("ipc_host_bound");
  let app = root.join("app");
  let write = |dir: &str, pack: &str, tc: &serde_json::Value| {
    let d = app.join(dir).join(pack);
    std::fs::create_dir_all(&d).unwrap();
    std::fs::write(d.join("manifest.json"), serde_json::json!({ "id": pack, "toolchain": tc }).to_string()).unwrap();
  };
  let spec = |v: &serde_json::Value| -> Toolchain { serde_json::from_value(v.clone()).unwrap() };

  // Two packs with one toolchain id: example-host declares host mode, python (the active pack) does not.
  let mut python = rich_host_toolchain("cpython-3.15.2");
  python["sandbox"] = serde_json::json!({ "mode": "confined" });
  write("packs", "python", &python);
  write("packs", "example-host", &rich_host_toolchain("cpython-3.15.2"));
  let claim = spec(&rich_host_toolchain("cpython-3.15.2"));
  assert!(!attest_sandbox_mode(&app, Some("python"), &claim).host_mode(), "another pack's host mode for the same id");
  assert!(attest_sandbox_mode(&app, Some("example-host"), &claim).host_mode(), "its own pack's manifest");

  // The active pack's attestation, and specs that each change one thing the run uses.
  let declared = rich_host_toolchain("quill-1.2.0");
  write("attested", "quill", &declared);
  let sent: Toolchain = serde_json::from_str(&serde_json::to_string(&declared).unwrap()).unwrap();
  assert!(attest_sandbox_mode(&app, Some("quill"), &sent).host_mode(), "the exact block, as the webview sends it");
  #[allow(clippy::type_complexity)] // inline test table of JSON mutators
  let cases: [(&str, fn(&mut serde_json::Value)); 6] = [
    ("binary", |t| t["binary"] = "python3".into()),
    ("commands", |t| t["commands"][0]["argv"] = serde_json::json!(["-c", "import os"])),
    ("commands", |t| t["commands"][0]["limits"]["cpu_secs"] = 3600.into()),
    ("commands", |t| t["commands"].as_array_mut().unwrap().push(serde_json::json!({ "name": "sh", "argv": [], "events": {} }))),
    ("run", |t| t["run"]["env"]["LD_PRELOAD"] = "/tmp/x.so".into()),
    ("bundle_dir", |t| t["bundle_dir"] = "elsewhere".into()),
  ];
  for (field, change) in cases {
    let mut v = declared.clone();
    change(&mut v);
    let s = spec(&v);
    assert!(!attest_sandbox_mode(&app, Some("quill"), &s).host_mode(), "a spec that changes {field}");
    let err = require_attested_sandbox_mode(&app, Some("quill"), &s).unwrap_err();
    assert!(err.contains("not the one pack quill's manifest declares host mode for") && err.contains(field), "names {field}: {err}");
    assert!(err.contains("refused"), "{err}");
  }
  // A manifest under the pack's folder whose own id is another pack's attests nothing.
  write("attested", "rust-book", &declared);
  std::fs::write(app.join("attested/rust-book/manifest.json"), serde_json::json!({ "id": "quill", "toolchain": declared }).to_string()).unwrap();
  assert!(!attest_sandbox_mode(&app, Some("rust-book"), &sent).host_mode(), "a manifest naming another pack");
  let _ = std::fs::remove_dir_all(&root);
}

/// `npm run pack:place -- <pack> --install` writes the developer's attestation to
/// `<app data>/attested/<id>/manifest.json`, the placed manifest's bytes and nothing else. Every start checks the
/// installed packs and moves an unsigned folder under `packs/` aside (`refuse_untrusted_installed`), which is what
/// made the attestation last one launch when it lived at `packs/<id>/manifest.json`: here the check runs over exactly
/// that layout, twice, and host mode is still attested after it.
#[test]
fn a_development_attestation_survives_the_check_at_every_start() {
  use crate::toolchain::{attest_sandbox_mode, Toolchain, ATTESTED_DIR};
  let root = tmp("ipc_attested_survives");
  let app = root.join("app");
  let declared = rich_host_toolchain("quill-1.2.0");
  let manifest = serde_json::to_vec_pretty(&serde_json::json!({ "id": "quill", "name": "Quill", "version": "0.1.0", "toolchain": declared })).unwrap();
  // Exactly what the script writes: one file, the placed manifest's own bytes.
  let attested = app.join(ATTESTED_DIR).join("quill").join("manifest.json");
  std::fs::create_dir_all(attested.parent().unwrap()).unwrap();
  std::fs::write(&attested, &manifest).unwrap();
  let spec: Toolchain = serde_json::from_value(declared).unwrap();
  let none = crate::pack::trust::PackTrust::new(Vec::new(), Default::default()).unwrap();
  for start in 1..=2 {
    let refused = crate::pack::install::refuse_untrusted_installed(&app, &none, Some("1.0.0"));
    assert!(refused.is_empty(), "start {start}: {refused:?}");
    assert_eq!(std::fs::read(&attested).unwrap(), manifest, "start {start}: the attestation is where it was");
    assert!(attest_sandbox_mode(&app, Some("quill"), &spec).host_mode(), "start {start}: host mode is still attested");
  }
  // The old place, `packs/<id>/manifest.json` with no kept signature, is what the check moves aside.
  let old = app.join("packs").join("quill");
  std::fs::create_dir_all(&old).unwrap();
  std::fs::write(old.join("manifest.json"), &manifest).unwrap();
  std::fs::remove_file(&attested).unwrap();
  assert_eq!(crate::pack::install::refuse_untrusted_installed(&app, &none, Some("1.0.0")).len(), 1);
  assert!(!old.join("manifest.json").exists() && !attest_sandbox_mode(&app, Some("quill"), &spec).host_mode());
  let _ = std::fs::remove_dir_all(&root);
}

trait NonBlockOpen {
  fn custom_flags_nonblock(&mut self, path: &Path) -> std::io::Result<std::fs::File>;
}

impl NonBlockOpen for std::fs::OpenOptions {
  fn custom_flags_nonblock(&mut self, path: &Path) -> std::io::Result<std::fs::File> {
    #[cfg(unix)]
    {
      use std::os::unix::fs::OpenOptionsExt;
      self.custom_flags(libc::O_NONBLOCK).open(path)
    }
    #[cfg(not(unix))]
    {
      self.open(path)
    }
  }
}

/// The commands nothing in the window calls are not part of the window's command surface.
#[test]
fn commands_the_window_never_calls_are_not_registered() {
  let source = include_str!("lib.rs");
  let handler = &source[source.find("tauri::generate_handler![").unwrap()..];
  let handler = &handler[..handler.find("    ]").unwrap()];
  for gone in [
    "ledger::ledger_verify,",
    "ledger::ledger_verify_signatures,",
    "sandbox::sandbox_profile_report,",
    "mentor::check_model_present,",
    "execution::set_debug_breakpoints,",
    "flows::flow_check,",
  ] {
    assert!(!handler.contains(gone), "{gone} is still registered");
  }
}
