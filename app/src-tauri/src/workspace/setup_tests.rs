//! Tests for `workspace_setup.rs`.

use super::*;
use crate::test_support::*;
use crate::toolchain;

#[test]
fn legacy_workspace_moves_into_the_pack_that_owned_it() {
  let base = tmp("migrate");
  let legacy = base.join("workspace");
  std::fs::create_dir_all(legacy.join("src")).unwrap();
  std::fs::write(legacy.join("Cargo.toml"), "[package]").unwrap();
  std::fs::write(legacy.join("src/main.rs"), "fn main() { /* learner work */ }").unwrap();
  std::fs::write(legacy.join(LEGACY_WORKSPACE_MARKER), "rust-1.97.0\n").unwrap();
  let ws = base.join("workspaces/rust-book");

  assert!(migrate_legacy_workspace(&legacy, &ws, "rust-1.97.0"));
  assert_eq!(
    std::fs::read_to_string(ws.join("src/main.rs")).unwrap(),
    "fn main() { /* learner work */ }"
  );
  assert!(!ws.join(LEGACY_WORKSPACE_MARKER).exists(), "the old marker is not carried over");
  assert!(!legacy.exists(), "the legacy dir is removed once its files have moved");
}

#[test]
fn legacy_workspace_is_left_alone_for_another_pack_or_existing_work() {
  let base = tmp("nomigrate");
  let legacy = base.join("workspace");
  std::fs::create_dir_all(&legacy).unwrap();
  std::fs::write(legacy.join("flow.md"), "prismpath work").unwrap();
  std::fs::write(legacy.join(LEGACY_WORKSPACE_MARKER), "prismpath-cli-0.1.0").unwrap();

  // A different pack's toolchain never claims it.
  let rust_ws = base.join("workspaces/rust-book");
  assert!(!migrate_legacy_workspace(&legacy, &rust_ws, "rust-1.97.0"));
  assert!(legacy.join("flow.md").exists());

  // The owning pack never overwrites work already in its new directory.
  let pp_ws = base.join("workspaces/prismpath");
  std::fs::create_dir_all(&pp_ws).unwrap();
  std::fs::write(pp_ws.join("flow.md"), "newer work").unwrap();
  assert!(!migrate_legacy_workspace(&legacy, &pp_ws, "prismpath-cli-0.1.0"));
  assert_eq!(std::fs::read_to_string(pp_ws.join("flow.md")).unwrap(), "newer work");
  assert!(legacy.join("flow.md").exists(), "nothing is lost");
}

#[test]
fn scaffold_writes_create_once_and_overwrite_files_and_skips_unresolved() {
  let ws = unique_dir("scaffold_no_vendor");
  // The rust-book scaffold itself is only `.cargo/config.toml` now (its company repository arrives with a lesson),
  // so a create-once file is added here to exercise that mode.
  let mut spec = toolchain::rust_toolchain_spec();
  spec.workspace_scaffold.push(crate::toolchain::toolchain::ScaffoldFile {
    path: "receive/src/main.rs".into(),
    content: "fn main() {}\n".into(),
    overwrite: false,
  });
  // No toolchain root ⇒ no vendored sources ⇒ `.cargo/config.toml` (needs ${vendor}) is skipped.
  scaffold_workspace(&spec, &ws, None).unwrap();
  assert!(ws.join("receive/src/main.rs").exists());
  assert!(!ws.join(".cargo/config.toml").exists(), "config.toml must self-skip without vendor");

  // A learner's edits to a create-once file survive re-scaffold.
  std::fs::write(ws.join("receive/src/main.rs"), "fn main() { /* mine */ }\n").unwrap();
  scaffold_workspace(&spec, &ws, None).unwrap();
  assert_eq!(
    std::fs::read_to_string(ws.join("receive/src/main.rs")).unwrap(),
    "fn main() { /* mine */ }\n",
    "create-once scaffold must never clobber learner content"
  );
  let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn scaffold_writes_and_rewrites_config_when_vendor_exists() {
  let ws = unique_dir("scaffold_vendor_ws");
  let tc = unique_dir("scaffold_vendor_tc");
  let root = tc.join("aarch64-unknown-linux-gnu");
  std::fs::create_dir_all(root.join("bin")).unwrap();
  let vendor = tc.join("vendor");
  std::fs::create_dir_all(&vendor).unwrap();

  let spec = toolchain::rust_toolchain_spec();
  scaffold_workspace(&spec, &ws, Some(&root)).unwrap();
  let cfg = ws.join(".cargo/config.toml");
  assert!(cfg.exists(), "config.toml must be written when vendored sources exist");
  let body = std::fs::read_to_string(&cfg).unwrap();
  assert!(body.contains(&vendor.to_string_lossy().to_string()), "vendor path must be templated in");

  // overwrite:true ⇒ a stale config is replaced on the next scaffold (install location can move).
  std::fs::write(&cfg, "stale\n").unwrap();
  scaffold_workspace(&spec, &ws, Some(&root)).unwrap();
  assert!(std::fs::read_to_string(&cfg).unwrap().contains("vendored-sources"));

  let _ = std::fs::remove_dir_all(&ws);
  let _ = std::fs::remove_dir_all(&tc);
}

#[test]
fn scaffold_writes_only_what_the_pack_declares_and_only_in_the_workspace() {
  // A pack with an empty scaffold gets nothing written, even when a
  // toolchain root with vendored sources exists. Nothing lands in the toolchain root either.
  let ws = unique_dir("scaffold_declared_only_ws");
  let tc = unique_dir("scaffold_declared_only_tc");
  let root = tc.join("aarch64-unknown-linux-gnu");
  std::fs::create_dir_all(root.join("bin")).unwrap();
  std::fs::create_dir_all(tc.join("vendor")).unwrap();

  let mut spec = toolchain::rust_toolchain_spec();
  spec.workspace_scaffold.clear();
  scaffold_workspace(&spec, &ws, Some(&root)).unwrap();
  assert!(!root.join(".cargo").exists(), "nothing is written into the toolchain root");
  assert!(!ws.join(".cargo").exists(), "an undeclared file is not written into the workspace");

  let _ = std::fs::remove_dir_all(&ws);
  let _ = std::fs::remove_dir_all(&tc);
}

#[test]
fn scaffold_paths_stay_inside_the_workspace() {
  use super::setup::scaffold_path_ok;
  for ok in ["main.py", ".cargo/config.toml", "receive/src/main.rs"] {
    assert!(scaffold_path_ok(ok), "{ok}");
  }
  for bad in ["", "../escape", "a/../../b", "/etc/passwd", "a//b", "./a", "C:/x", "a\\b"] {
    assert!(!scaffold_path_ok(bad), "{bad}");
  }
}
