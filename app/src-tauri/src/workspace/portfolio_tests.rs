//! Tests for `portfolio.rs`.

use super::*;
use crate::test_support::*;
use crate::toolchain;
use crate::execution::runner::*;

#[test]
fn a_restored_gate_runs_in_a_multi_crate_workspace() {
  // The portfolio's gate path end to end, against the real toolchain in the sandbox: a two-crate
  // workspace, a lesson-delivered acceptance test, the learner gutting it, the restore putting it
  // back, and `cargo test -p receive <gate>` reporting the gate by name (what the flow observes).
  let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
  let root = toolchain::resolve_toolchain_in_roots(&[base.join("toolchains/rust-book").join(toolchain::get_target_triple())], "cargo").1.unwrap_or_default();
  let manifest = base.join("../public/packs/rust-book/manifest.json");
  if !root.join("bin/cargo").exists() || !manifest.exists() {
    eprintln!("[skip] rust-book toolchain not placed");
    return;
  }
  let text = std::fs::read_to_string(&manifest).unwrap();
  let mut spec: toolchain::Toolchain =
    serde_json::from_value(serde_json::from_str::<serde_json::Value>(&text).unwrap()["toolchain"].clone()).unwrap();
  // The portfolio starts as a workspace, so the single-package scaffold must not be written here.
  spec.workspace_scaffold.retain(|f| f.path == ".cargo/config.toml");

  let ws = unique_dir("portfolio_gate");
  let w = |p: &str, c: &str| {
    let t = ws.join(p);
    std::fs::create_dir_all(t.parent().unwrap()).unwrap();
    std::fs::write(t, c).unwrap();
  };
  w("Cargo.toml", "[workspace]\nmembers = [\"receive\", \"qc-core\"]\nresolver = \"3\"\n");
  w("qc-core/Cargo.toml", "[package]\nname = \"qc-core\"\nversion = \"0.1.0\"\nedition = \"2024\"\n");
  w("qc-core/src/lib.rs", "pub fn short(expected: u32, received: u32) -> bool { received < expected }\n");
  w(
    "receive/Cargo.toml",
    "[package]\nname = \"receive\"\nversion = \"0.1.0\"\nedition = \"2024\"\n[dependencies]\nqc-core = { path = \"../qc-core\" }\n",
  );
  w("receive/src/main.rs", "fn main() { println!(\"short: {}\", qc_core::short(10, 9)); }\n");
  let gate_src = "#[test]\nfn gate_ch02_short_count_is_reported() {\n    let out = std::process::Command::new(env!(\"CARGO_BIN_EXE_receive\")).output().unwrap();\n    assert!(String::from_utf8_lossy(&out.stdout).contains(\"short: true\"));\n}\n";
  let gate = portfolio::PortfolioFile {
    path: "receive/tests/gate_ch02.rs".into(),
    content: gate_src.into(),
    sha256: crate::encoding::sha256_hex(gate_src),
    mode: portfolio::FileMode::Gate,
  };
  portfolio::materialize_in(&ws, std::slice::from_ref(&gate), None, validate_workspace_rel_path).unwrap();
  // The learner guts the acceptance test; the restore before the run puts it back.
  w("receive/tests/gate_ch02.rs", "#[test]\nfn gate_ch02_short_count_is_reported() {}\n");
  let r = portfolio::materialize_in(&ws, &[gate], None, validate_workspace_rel_path).unwrap();
  assert_eq!(r.restored, vec!["receive/tests/gate_ch02.rs"]);

  let args = Some(vec!["-p".into(), "receive".into(), "gate_ch02".into()]);
  let out = run_toolchain_in(&ws, &root.join("bin/cargo"), Some(root.clone()), &spec, "test", args, None, None).unwrap();
  assert!(out.success, "gate should pass:\n{}\n{}", out.stdout, out.stderr);
  assert!(
    out.stdout.lines().any(|l| l.trim() == "test gate_ch02_short_count_is_reported ... ok"),
    "the gate is reported by name:\n{}",
    out.stdout
  );
  let _ = std::fs::remove_dir_all(&ws);
}
