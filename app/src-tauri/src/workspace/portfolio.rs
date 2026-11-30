//! Lesson-delivered files for an accreting portfolio.
//!
//! A pack's lessons bring files into the learner's workspace in three ownership modes, and the mode
//! decides who owns the bytes afterward:
//!
//! - **gate**: the acceptance tests, fixtures, and expected outputs a lesson completes on. Written when
//!   the lesson opens and again before every gate run, always from the pack's copy, so an edited test
//!   or an edited `expected/` file is never what passes. The learner can read them, which is part of
//!   the lesson, and a restore is reported rather than silent.
//! - **starter**: signatures with `todo!()` bodies, scaffolding the learner then fills. Written only if
//!   absent, and never touched again: from that moment the file is the learner's.
//! - **reference**: a catch-up checkpoint at an act boundary, applied only when the learner asks. Any
//!   learner file it would replace is first copied to `archive/<label>/<path>`, a visible folder, so
//!   adopting the reference never destroys work.
//!
//! Content arrives with its sha256, which is verified before anything is written, so a stale or
//! corrupted pack asset cannot silently become a gate.

use serde::{Deserialize, Serialize};
use crate::encoding::sha256_hex;
use std::path::Path;

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum FileMode {
  Gate,
  Starter,
  Reference,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct PortfolioFile {
  /// Workspace-relative path, validated like every other workspace write.
  pub path: String,
  pub content: String,
  /// Lowercase hex sha256 of `content`.
  pub sha256: String,
  pub mode: FileMode,
}

/// What a materialization did, so the terminal and lesson can say it plainly.
#[derive(Debug, Clone, Default, Serialize, PartialEq)]
pub struct MaterializeReport {
  /// Written where nothing existed.
  pub created: Vec<String>,
  /// Gate files that existed with different content and were put back.
  pub restored: Vec<String>,
  /// Learner files copied aside before a reference file replaced them (the archive paths).
  pub archived: Vec<String>,
  /// Present and left alone (an existing starter, or a gate or reference already identical).
  pub unchanged: Vec<String>,
  /// Pack test files the lesson does not run, removed.
  pub retired: Vec<String>,
}

/// Apply `files` to the workspace. `archive_label` names the folder under `archive/` that reference
/// files archive into; it is required when any file is a reference, so adopting a checkpoint always
/// says where the learner's previous work went.
pub fn materialize_in(
  ws_dir: &Path,
  files: &[PortfolioFile],
  archive_label: Option<&str>,
  validate_path: impl Fn(&str) -> Result<(), String>,
) -> Result<MaterializeReport, String> {
  // Validate everything before writing anything, so a bad entry cannot leave a half-applied lesson.
  // Nor may any of them go through a link a learner's program left (no_link_path).
  for f in files {
    validate_path(&f.path)?;
    super::fs::no_link_path(ws_dir, &f.path)?;
    if sha256_hex(&f.content) != f.sha256.to_ascii_lowercase() {
      return Err(format!("{}: content does not match its declared sha256", f.path));
    }
  }
  let needs_label = files.iter().any(|f| f.mode == FileMode::Reference);
  let label = match (needs_label, archive_label) {
    (true, Some(l)) => {
      validate_path(&format!("archive/{l}"))?;
      for f in files.iter().filter(|f| f.mode == FileMode::Reference) {
        super::fs::no_link_path(ws_dir, &format!("archive/{l}/{}", f.path))?;
      }
      Some(l)
    }
    (true, None) => return Err("adopting reference files needs an archive label".into()),
    (false, _) => None,
  };

  let mut report = MaterializeReport::default();
  for f in files {
    let target = super::fs::no_link_path(ws_dir, &f.path)?;
    let existing = std::fs::read_to_string(&target).ok();
    let same = existing.as_deref() == Some(f.content.as_str());
    match f.mode {
      FileMode::Starter if existing.is_some() => {
        report.unchanged.push(f.path.clone());
        continue;
      }
      _ if same => {
        report.unchanged.push(f.path.clone());
        continue;
      }
      FileMode::Reference => {
        if let (Some(old), Some(label)) = (&existing, label) {
          let rel = format!("archive/{label}/{}", f.path);
          write_file(&super::fs::no_link_path(ws_dir, &rel)?, old)?;
          report.archived.push(rel);
        }
      }
      _ => {}
    }
    write_file(&target, &f.content)?;
    match (f.mode, existing.is_some()) {
      (_, false) => report.created.push(f.path.clone()),
      (FileMode::Gate, true) => report.restored.push(f.path.clone()),
      (_, true) => report.created.push(f.path.clone()),
    }
  }
  Ok(report)
}

/// Remove the pack's test files a lesson does not run (`retired` in the portfolio index), so a test run
/// discovers only the lesson's own tests: an act stops running the previous act's, and a test a lesson
/// brought never outlives it. These are gate files, pack-owned and restored from the pack before every run,
/// so removing them loses nothing of the learner's. A path the same call writes is kept; only regular files
/// are removed, never a directory or a link. Returns the paths removed.
pub fn retire_in(
  ws_dir: &Path,
  paths: &[String],
  keep: &[PortfolioFile],
  validate_path: impl Fn(&str) -> Result<(), String>,
) -> Result<Vec<String>, String> {
  for p in paths {
    validate_path(p)?;
  }
  let mut removed = Vec::new();
  for p in paths {
    if keep.iter().any(|f| &f.path == p) {
      continue;
    }
    // Never through a linked folder: `gates -> elsewhere` would remove elsewhere's files.
    let Ok(target) = super::fs::no_link_path(ws_dir, p) else { continue };
    match std::fs::symlink_metadata(&target) {
      Ok(m) if m.file_type().is_file() => {
        std::fs::remove_file(&target).map_err(|e| format!("{p}: {e}"))?;
        removed.push(p.clone());
      }
      _ => {}
    }
  }
  Ok(removed)
}

/// The pack-owned folder whose `test_*.py` files a Python pack's test run discovers.
const PACK_TEST_DIR: &str = "gates";

/// Remove every `gates/test_*.py` the lesson's own gate entries do not keep, including a test an older
/// version of the pack brought that the current index no longer names anywhere, so `retire_in` can never
/// list it. One such leftover (a workspace adopted under an older Python pack kept `gates/test_money.py`)
/// errored on every run and kept the whole suite from passing (2026-10-27). `gates/` is pack-owned
/// and read-only; the learner's own tests live in `tests/` or the workspace root. Only regular files directly
/// in a real `gates/` directory are removed, never a link, a directory, or anything nested deeper, so the
/// Rust pack's `<crate>/tests/gates/gate_*.rs` is outside it. Returns the paths removed, sorted.
pub fn sweep_stale_gate_tests_in(ws_dir: &Path, keep: &[PortfolioFile]) -> Result<Vec<String>, String> {
  let dir = ws_dir.join(PACK_TEST_DIR);
  match std::fs::symlink_metadata(&dir) {
    Ok(m) if m.file_type().is_dir() => {}
    _ => return Ok(Vec::new()),
  }
  let mut removed = Vec::new();
  for entry in std::fs::read_dir(&dir).map_err(|e| format!("{PACK_TEST_DIR}: {e}"))? {
    let entry = entry.map_err(|e| format!("{PACK_TEST_DIR}: {e}"))?;
    let Ok(name) = entry.file_name().into_string() else { continue };
    if !(name.starts_with("test_") && name.ends_with(".py")) {
      continue;
    }
    let rel = format!("{PACK_TEST_DIR}/{name}");
    if keep.iter().any(|f| f.mode == FileMode::Gate && f.path == rel) {
      continue;
    }
    match entry.file_type() {
      Ok(t) if t.is_file() => {
        std::fs::remove_file(entry.path()).map_err(|e| format!("{rel}: {e}"))?;
        removed.push(rel);
      }
      _ => {}
    }
  }
  removed.sort();
  Ok(removed)
}

/// Where the workspace records which layout its files follow.
const LAYOUT_MARKER: &str = ".journeyman/layout";
/// Top-level entries a layout migration leaves in place: the app's plumbing, the build cache, and the
/// archive itself.
const MIGRATION_KEEPS: [&str; 4] = ["target", ".cargo", ".journeyman", "archive"];

/// Move a workspace onto a pack's declared layout without losing anything.
///
/// A pack that changes how its workspace is organised (the rust-book's single package becoming the
/// portfolio's multi-crate workspace) declares a new `workspace_layout`. When the recorded layout
/// differs, every learner entry at the top level moves, by rename, into `archive/<label>/`, a visible
/// folder, and the new scaffold is then written into the emptied root. A fresh workspace is simply
/// stamped. Returns a one-line notice for the learner when something moved, naming where it went.
pub fn migrate_layout(ws: &Path, layout: &str, stamp: &str) -> Result<Option<String>, String> {
  let marker = super::fs::no_link_path(ws, LAYOUT_MARKER)?;
  let current = std::fs::read_to_string(&marker).ok().map(|s| s.trim().to_string());
  if current.as_deref() == Some(layout) {
    return Ok(None);
  }
  let mut entries: Vec<std::path::PathBuf> = std::fs::read_dir(ws)
    .map_err(|e| e.to_string())?
    .flatten()
    .map(|e| e.path())
    .filter(|p| {
      let name = p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
      !MIGRATION_KEEPS.contains(&name.as_str()) && !name.starts_with('.')
    })
    .collect();
  entries.sort();
  let mut notice = None;
  if !entries.is_empty() {
    let from = current.unwrap_or_else(|| "previous".to_string());
    let label = format!("{from}-{stamp}");
    let dest = super::fs::no_link_path(ws, &format!("archive/{label}"))?;
    std::fs::create_dir_all(&dest).map_err(|e| e.to_string())?;
    for entry in &entries {
      let name = entry.file_name().ok_or("unnamed entry")?;
      std::fs::rename(entry, dest.join(name)).map_err(|e| format!("{}: {e}", entry.display()))?;
    }
    // The learner's working versions were of the old layout's files, which no longer fit.
    super::rollback::clear(ws);
    notice = Some(format!(
      "This pack's workspace has a new layout. Your previous work is safe in archive/{label}/ ({} item{}).",
      entries.len(),
      if entries.len() == 1 { "" } else { "s" }
    ));
  }
  write_file(&marker, &format!("{layout}\n"))?;
  Ok(notice)
}

/// A UTC timestamp for archive labels, `YYYYMMDD-HHMMSS`, without a date crate.
pub fn utc_stamp(unix_secs: u64) -> String {
  let days = (unix_secs / 86_400) as i64;
  let secs = unix_secs % 86_400;
  // Civil-from-days (Howard Hinnant's algorithm), valid for the proleptic Gregorian calendar.
  let z = days + 719_468;
  let era = z.div_euclid(146_097);
  let doe = z.rem_euclid(146_097);
  let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
  let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
  let mp = (5 * doy + 2) / 153;
  let d = doy - (153 * mp + 2) / 5 + 1;
  let m = if mp < 10 { mp + 3 } else { mp - 9 };
  let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
  format!("{y:04}{m:02}{d:02}-{:02}{:02}{:02}", secs / 3600, secs % 3600 / 60, secs % 60)
}

fn write_file(target: &Path, content: &str) -> Result<(), String> {
  if let Some(parent) = target.parent() {
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
  }
  std::fs::write(target, content).map_err(|e| format!("{}: {e}", target.display()))
}

#[cfg(test)]
mod tests {
  use super::*;

  fn ws(name: &str) -> std::path::PathBuf {
    let d = std::env::temp_dir().join(format!("jm_portfolio_{name}_{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    std::fs::create_dir_all(&d).unwrap();
    d
  }
  fn file(path: &str, content: &str, mode: FileMode) -> PortfolioFile {
    PortfolioFile { path: path.into(), content: content.into(), sha256: sha256_hex(content), mode }
  }
  fn ok(_: &str) -> Result<(), String> {
    Ok(())
  }

  #[test]
  fn gate_files_are_restored_and_the_restore_is_reported() {
    let d = ws("gate");
    let gate = file("receive/tests/gate_ch02.rs", "#[test] fn gate_ch02_x() {}\n", FileMode::Gate);
    let r = materialize_in(&d, std::slice::from_ref(&gate), None, ok).unwrap();
    assert_eq!(r.created, vec!["receive/tests/gate_ch02.rs"]);
    // The learner edits the acceptance test to make it pass.
    std::fs::write(d.join("receive/tests/gate_ch02.rs"), "#[test] fn gate_ch02_x() { /* gutted */ }\n").unwrap();
    let r = materialize_in(&d, std::slice::from_ref(&gate), None, ok).unwrap();
    assert_eq!(r.restored, vec!["receive/tests/gate_ch02.rs"]);
    assert_eq!(std::fs::read_to_string(d.join("receive/tests/gate_ch02.rs")).unwrap(), gate.content);
    // Untouched: reported as unchanged, not restored.
    let r = materialize_in(&d, &[gate], None, ok).unwrap();
    assert!(r.restored.is_empty() && r.unchanged.len() == 1);
    let _ = std::fs::remove_dir_all(&d);
  }

  #[test]
  fn retired_tests_leave_the_workspace_but_kept_and_learner_files_stay() {
    let d = ws("retire");
    std::fs::create_dir_all(d.join("gates/data")).unwrap();
    std::fs::write(d.join("gates/test_act1.py"), "old act's test\n").unwrap();
    let kept = file("gates/test_act2.py", "this lesson's test\n", FileMode::Gate);
    std::fs::write(d.join("gates/test_act2.py"), &kept.content).unwrap();
    let retire = vec![
      "gates/test_act1.py".to_string(),
      "gates/test_act2.py".to_string(), // also written by this call: kept
      "gates/test_never_brought.py".to_string(), // absent: nothing to do
      "gates/data".to_string(), // a directory: never removed
    ];
    let removed = retire_in(&d, &retire, std::slice::from_ref(&kept), ok).unwrap();
    assert_eq!(removed, vec!["gates/test_act1.py"]);
    assert!(!d.join("gates/test_act1.py").exists());
    assert!(d.join("gates/test_act2.py").exists() && d.join("gates/data").is_dir());
    // A path the workspace refuses refuses the whole call before anything is removed.
    std::fs::write(d.join("gates/test_act1.py"), "x").unwrap();
    let refuse = |p: &str| if p.contains("..") { Err("outside".to_string()) } else { Ok(()) };
    assert!(retire_in(&d, &["gates/test_act1.py".into(), "../x".into()], &[], refuse).is_err());
    assert!(d.join("gates/test_act1.py").exists());
    let _ = std::fs::remove_dir_all(&d);
  }

  #[test]
  fn stale_gate_tests_no_index_names_leave_but_nothing_else_does() {
    let d = ws("sweep");
    for dir in ["gates/sub", "gates/test_dir.py", "tests", "capa/tests/gates"] {
      std::fs::create_dir_all(d.join(dir)).unwrap();
    }
    // An older pack version's test the current index lists nowhere, and the lesson's own.
    std::fs::write(d.join("gates/test_money.py"), "from gates.harness import _Yours\n").unwrap();
    let kept = file("gates/test_act2.py", "this lesson's test\n", FileMode::Gate);
    std::fs::write(d.join("gates/test_act2.py"), &kept.content).unwrap();
    // A starter entry at a test path is not a gate and keeps nothing.
    let starter = file("gates/test_starter.py", "x\n", FileMode::Starter);
    std::fs::write(d.join("gates/test_starter.py"), "x\n").unwrap();
    // Not swept: the pack's helpers, anything nested, the learner's tests, the Rust pack's gates.
    let stays = ["gates/harness.py", "gates/sub/test_nested.py", "tests/test_mine.py", "test_root.py", "capa/tests/gates/gate_ch18_01.rs"];
    for p in stays {
      std::fs::write(d.join(p), "x\n").unwrap();
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(d.join("tests/test_mine.py"), d.join("gates/test_link.py")).unwrap();
    let removed = sweep_stale_gate_tests_in(&d, &[kept.clone(), starter]).unwrap();
    assert_eq!(removed, vec!["gates/test_money.py", "gates/test_starter.py"]);
    assert!(d.join("gates/test_act2.py").exists() && d.join("gates/test_dir.py").is_dir());
    for p in stays {
      assert!(d.join(p).exists(), "{p} was removed");
    }
    #[cfg(unix)]
    assert!(std::fs::symlink_metadata(d.join("gates/test_link.py")).is_ok());
    // A workspace with no gates/ folder (the Rust pack's) has nothing to sweep.
    let rust = ws("sweep_rust");
    std::fs::create_dir_all(rust.join("capa/tests/gates")).unwrap();
    std::fs::write(rust.join("capa/tests/gates/test_x.py"), "x\n").unwrap();
    assert!(sweep_stale_gate_tests_in(&rust, &[]).unwrap().is_empty());
    assert!(rust.join("capa/tests/gates/test_x.py").exists());
    let _ = std::fs::remove_dir_all(&d);
    let _ = std::fs::remove_dir_all(&rust);
  }

  #[test]
  fn starter_files_are_written_once_and_then_belong_to_the_learner() {
    let d = ws("starter");
    let starter = file("receive/src/lib.rs", "pub fn receive() { todo!() }\n", FileMode::Starter);
    materialize_in(&d, std::slice::from_ref(&starter), None, ok).unwrap();
    std::fs::write(d.join("receive/src/lib.rs"), "pub fn receive() { /* mine */ }\n").unwrap();
    let r = materialize_in(&d, &[starter], None, ok).unwrap();
    assert_eq!(r.unchanged, vec!["receive/src/lib.rs"]);
    assert!(std::fs::read_to_string(d.join("receive/src/lib.rs")).unwrap().contains("mine"));
    let _ = std::fs::remove_dir_all(&d);
  }

  #[test]
  fn adopting_a_reference_archives_the_learners_version_first() {
    let d = ws("reference");
    std::fs::create_dir_all(d.join("qc-core/src")).unwrap();
    std::fs::write(d.join("qc-core/src/lib.rs"), "// my eccentric struct\n").unwrap();
    let reference = file("qc-core/src/lib.rs", "// the reference\n", FileMode::Reference);
    // A reference needs somewhere to put the learner's work.
    assert!(materialize_in(&d, std::slice::from_ref(&reference), None, ok).is_err());
    let r = materialize_in(&d, &[reference], Some("act1-2026-10-02"), ok).unwrap();
    assert_eq!(r.archived, vec!["archive/act1-2026-10-02/qc-core/src/lib.rs"]);
    assert_eq!(
      std::fs::read_to_string(d.join("archive/act1-2026-10-02/qc-core/src/lib.rs")).unwrap(),
      "// my eccentric struct\n"
    );
    assert_eq!(std::fs::read_to_string(d.join("qc-core/src/lib.rs")).unwrap(), "// the reference\n");
    let _ = std::fs::remove_dir_all(&d);
  }

  #[test]
  fn a_layout_change_archives_the_old_workspace_and_never_deletes() {
    let d = ws("layout");
    std::fs::create_dir_all(d.join("src")).unwrap();
    std::fs::write(d.join("Cargo.toml"), "[package]\nname = \"journeyman_workspace\"\n").unwrap();
    std::fs::write(d.join("src/main.rs"), "fn main() { /* my guessing game */ }\n").unwrap();
    std::fs::write(d.join("Cargo.lock"), "# lock\n").unwrap();
    std::fs::create_dir_all(d.join("target/debug")).unwrap();
    std::fs::create_dir_all(d.join(".cargo")).unwrap();
    std::fs::create_dir_all(d.join(".journeyman/rollback/tut-03/files")).unwrap();

    let notice = migrate_layout(&d, "portfolio-1", "20261002-120000").unwrap().unwrap();
    assert!(!d.join(".journeyman/rollback").exists(), "the old layout's working versions do not fit the new one");
    assert!(notice.contains("archive/previous-20261002-120000/"), "{notice}");
    let kept = d.join("archive/previous-20261002-120000");
    assert!(kept.join("src/main.rs").exists() && kept.join("Cargo.toml").exists() && kept.join("Cargo.lock").exists());
    // The root is clear for the new scaffold; plumbing and the build cache stay where they were.
    assert!(!d.join("Cargo.toml").exists() && !d.join("src").exists());
    assert!(d.join("target/debug").exists() && d.join(".cargo").exists());
    // Same layout again: nothing moves.
    std::fs::write(d.join("Cargo.toml"), "[workspace]\n").unwrap();
    assert_eq!(migrate_layout(&d, "portfolio-1", "20261002-130000").unwrap(), None);
    assert!(d.join("Cargo.toml").exists());
    // A later layout archives under the layout it came from.
    let n = migrate_layout(&d, "portfolio-2", "20261003-090000").unwrap().unwrap();
    assert!(n.contains("archive/portfolio-1-20261003-090000/"), "{n}");
    assert!(d.join("archive/previous-20261002-120000/src/main.rs").exists(), "older archives untouched");
    let _ = std::fs::remove_dir_all(&d);
  }

  #[test]
  fn a_fresh_workspace_is_only_stamped() {
    let d = ws("fresh");
    assert_eq!(migrate_layout(&d, "portfolio-1", "x").unwrap(), None);
    assert_eq!(std::fs::read_to_string(d.join(".journeyman/layout")).unwrap(), "portfolio-1\n");
    assert!(!d.join("archive").exists());
    let _ = std::fs::remove_dir_all(&d);
  }

  #[test]
  fn utc_stamps_are_calendar_correct() {
    assert_eq!(utc_stamp(0), "19700101-000000");
    assert_eq!(utc_stamp(951_782_400), "20000229-000000"); // a leap day
    assert_eq!(utc_stamp(1_790_899_200 + 3_661), "20261002-010101"); // checked against Python's datetime
  }

  #[test]
  fn nothing_is_written_when_any_entry_is_bad() {
    let d = ws("atomic");
    let good = file("a/ok.rs", "ok\n", FileMode::Gate);
    let mut bad = file("a/bad.rs", "bad\n", FileMode::Gate);
    bad.sha256 = sha256_hex("something else");
    assert!(materialize_in(&d, &[good.clone(), bad], None, ok).is_err());
    assert!(!d.join("a/ok.rs").exists(), "a later bad entry must stop the earlier write");
    let refuse = |p: &str| if p.contains("..") || p.starts_with(".cargo") { Err("no".to_string()) } else { Ok(()) };
    let escape = file(".cargo/config.toml", "x", FileMode::Gate);
    assert!(materialize_in(&d, &[good, escape], None, refuse).is_err());
    assert!(!d.join("a/ok.rs").exists());
    let _ = std::fs::remove_dir_all(&d);
  }
}
