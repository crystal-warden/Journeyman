//! Tests for `workspace_fs.rs`.

use super::*;
use std::path::PathBuf;
use crate::test_support::*;

#[test]
fn pack_ids_are_plain_identifiers_never_paths() {
  for ok in ["rust-book", "prismpath", "python", "a.b_c-1"] {
    assert!(valid_pack_id(ok), "{ok} should be valid");
  }
  for bad in ["", ".", "..", "../x", "a/b", "a\\b", "_shell", "x y", &"z".repeat(65)] {
    assert!(!valid_pack_id(bad), "{bad:?} must be refused");
  }
}

/// The same table every other copy of the rule runs (scripts/pack_id_parity.test.ts): one rule, five places.
#[test]
fn pack_ids_follow_the_one_table_every_copy_of_the_rule_runs() {
  let table: serde_json::Value = serde_json::from_str(include_str!("../../../scripts/pack_id_cases.json")).unwrap();
  let cases = table["cases"].as_array().unwrap();
  assert!(cases.len() > 20);
  for case in cases {
    let id = case["id"].as_str().unwrap();
    assert_eq!(valid_pack_id(id), case["valid"].as_bool().unwrap(), "{id:?}: {}", case["why"]);
  }
}

#[test]
fn each_pack_gets_its_own_directory() {
  let root = PathBuf::from("/data/workspaces");
  assert_eq!(pack_workspace_path(&root, Some("rust-book")), root.join("rust-book"));
  assert_eq!(pack_workspace_path(&root, Some("prismpath")), root.join("prismpath"));
  assert_eq!(pack_workspace_path(&root, None), root.join("_shell"));
  assert_ne!(
    pack_workspace_path(&root, Some("rust-book")),
    pack_workspace_path(&root, Some("prismpath"))
  );
}

#[test]
fn path_resolution_handles_tilde_dots_and_refuses_escapes_and_absolute_paths() {
  assert_eq!(resolve_workspace_path("", "~").unwrap(), "");
  assert_eq!(resolve_workspace_path("", "~/projects").unwrap(), "projects");
  assert_eq!(resolve_workspace_path("projects/hello", "..").unwrap(), "projects");
  assert_eq!(resolve_workspace_path("projects/hello", "../..").unwrap(), "");
  assert_eq!(resolve_workspace_path("projects/hello", "~/src").unwrap(), "src");

  let err_msg = "Journeyman's terminal works inside your workspace; ~ is your workspace.";
  assert_eq!(resolve_workspace_path("", "..").unwrap_err(), err_msg);
  assert_eq!(resolve_workspace_path("projects", "../..").unwrap_err(), err_msg);
  assert_eq!(resolve_workspace_path("", "/etc/passwd").unwrap_err(), err_msg);
  assert_eq!(resolve_workspace_path("projects", "/home/user").unwrap_err(), err_msg);
}

#[test]
fn working_directory_outside_workspace_is_refused() {
  let ws = tmp("ws_outside_refused");
  assert!(resolve_working_dir(&ws, Some("..")).is_err());
  assert!(resolve_working_dir(&ws, Some("/etc")).is_err());
}

#[cfg(unix)]
#[test]
fn symlink_escaping_workspace_is_refused_for_all_ops() {
  let root = tmp("symlink_refused");
  let outside_dir = root.join("outside_dir");
  std::fs::create_dir_all(&outside_dir).unwrap();
  let outside_file = outside_dir.join("secret.txt");
  std::fs::write(&outside_file, "secret data").unwrap();

  let ws = root.join("ws");
  std::fs::create_dir_all(&ws).unwrap();
  std::fs::write(ws.join("normal.txt"), "hello").unwrap();

  // Create symlink to directory outside workspace
  std::os::unix::fs::symlink(&outside_dir, ws.join("link_dir")).unwrap();
  // Create symlink to file outside workspace
  std::os::unix::fs::symlink(&outside_file, ws.join("link_file")).unwrap();

  let err_msg = "Journeyman's terminal works inside your workspace; ~ is your workspace.";

  // 1. read / cat / contained_path
  assert_eq!(contained_path(&ws, "link_file").unwrap_err(), err_msg);
  assert_eq!(contained_path(&ws, "link_dir").unwrap_err(), err_msg);
  assert_eq!(contained_path(&ws, "link_dir/secret.txt").unwrap_err(), err_msg);

  // 2. write / create file / create dir
  assert_eq!(contained_path(&ws, "link_dir/new.txt").unwrap_err(), err_msg);
  assert_eq!(contained_path(&ws, "link_dir/new_dir").unwrap_err(), err_msg);

  // 3. rename (both from and to)
  assert_eq!(contained_path(&ws, "link_file").unwrap_err(), err_msg);

  // 4. delete / delete_workspace_file_in
  assert_eq!(delete_workspace_file_in(&ws, "link_file").unwrap_err(), err_msg);
  assert_eq!(delete_workspace_file_in(&ws, "link_dir").unwrap_err(), err_msg);

  // 5. resolve_working_dir
  assert!(resolve_working_dir(&ws, Some("link_dir")).is_err());

  // 6. list_workspace_files_in: shows links as entries, no outside files
  let list = list_workspace_files_in(&ws);
  assert_eq!(list, vec!["link_dir".to_string(), "link_file".to_string(), "normal.txt".to_string()]);

  // 7. Ordinary paths inside workspace still work
  let canon_normal = contained_path(&ws, "normal.txt").unwrap();
  assert_eq!(canon_normal, ws.join("normal.txt").canonicalize().unwrap());
  let canon_new = contained_path(&ws, "new_inside.txt").unwrap();
  assert_eq!(canon_new, ws.canonicalize().unwrap().join("new_inside.txt"));
}

#[test]
fn redirection_path_containment_refuses_outside_paths() {
  let ws = tempfile::tempdir().unwrap();
  assert!(write_redirect_output(ws.path(), "../outside.txt", "data", false).is_err());
  assert!(write_redirect_output(ws.path(), "/etc/passwd", "data", false).is_err());
}

#[test]
fn redirection_overwrite_vs_append() {
  let ws = tempfile::tempdir().unwrap();
  write_redirect_output(ws.path(), "out.txt", "line1\n", false).unwrap();
  let content1 = std::fs::read_to_string(ws.path().join("out.txt")).unwrap();
  assert_eq!(content1, "line1\n");

  // Overwrite >
  write_redirect_output(ws.path(), "out.txt", "line2\n", false).unwrap();
  let content2 = std::fs::read_to_string(ws.path().join("out.txt")).unwrap();
  assert_eq!(content2, "line2\n");

  // Append >>
  write_redirect_output(ws.path(), "out.txt", "more\n", true).unwrap();
  let content3 = std::fs::read_to_string(ws.path().join("out.txt")).unwrap();
  assert_eq!(content3, "line2\nmore\n");
}

#[test]
fn workspace_paths_are_fenced() {
  // The webview is inside the app, but "the caller is polite" is not a boundary.
  for bad in [
    "../outside.rs",
    "src/../../etc/passwd",
    "/etc/passwd",
    "target/debug/x",
    ".cargo/config.toml",
    ".journeyman/serve-bridge",
    "src//double.rs",
    "src/./dot.rs",
    "src\\win.rs",
    "",
    "src/spaces in name.rs",
    "Cargo.lock",
  ] {
    assert!(validate_workspace_rel_path(bad).is_err(), "{bad:?} must be rejected");
  }
  for good in ["src/main.rs", "src/garden/vegetables.rs", "poem.txt", "Cargo.toml", "tests/integration.rs"] {
    assert!(validate_workspace_rel_path(good).is_ok(), "{good:?} must be allowed");
  }
}

#[test]
fn delete_outside_archive_moves_to_archive_deleted_stamp() {
  let temp = tempfile::tempdir().unwrap();
  let ws = temp.path();
  std::fs::create_dir_all(ws.join("src")).unwrap();
  std::fs::write(ws.join("src/main.rs"), "fn main() {}").unwrap();

  let res = delete_workspace_file_in(ws, "src/main.rs");
  assert!(res.is_ok());

  assert!(!ws.join("src/main.rs").exists());

  let archive_dir = ws.join("archive");
  assert!(archive_dir.exists());

  let entries: Vec<_> = std::fs::read_dir(&archive_dir)
    .unwrap()
    .flatten()
    .collect();
  assert_eq!(entries.len(), 1);
  let deleted_dir_name = entries[0].file_name().to_string_lossy().into_owned();
  assert!(deleted_dir_name.starts_with("deleted-"));

  let moved_file = entries[0].path().join("src/main.rs");
  assert!(moved_file.exists());
  assert_eq!(std::fs::read_to_string(&moved_file).unwrap(), "fn main() {}");
}

#[test]
fn deleting_the_same_path_twice_keeps_both_archived_copies() {
  let temp = tempfile::tempdir().unwrap();
  let ws = temp.path();
  std::fs::write(ws.join("notes.txt"), "first").unwrap();
  delete_workspace_file_in(ws, "notes.txt").unwrap();
  std::fs::write(ws.join("notes.txt"), "second").unwrap();
  delete_workspace_file_in(ws, "notes.txt").unwrap();
  let mut kept: Vec<String> = std::fs::read_dir(ws.join("archive"))
    .unwrap()
    .flatten()
    .map(|e| std::fs::read_to_string(e.path().join("notes.txt")).unwrap())
    .collect();
  kept.sort();
  assert_eq!(kept, ["first", "second"], "neither archived copy may replace the other");
}

#[test]
fn delete_inside_archive_removes_permanently() {
  let temp = tempfile::tempdir().unwrap();
  let ws = temp.path();
  let arch_file = ws.join("archive/old.txt");
  std::fs::create_dir_all(arch_file.parent().unwrap()).unwrap();
  std::fs::write(&arch_file, "old content").unwrap();

  let res = delete_workspace_file_in(ws, "archive/old.txt");
  assert!(res.is_ok());
  assert!(!arch_file.exists());
}

#[test]
fn directory_listing_reports_empty_folders_and_caps_at_2000() {
  let temp = tempfile::tempdir().unwrap();
  let ws = temp.path();

  std::fs::create_dir_all(ws.join("src")).unwrap();
  std::fs::write(ws.join("src/main.rs"), "fn main() {}").unwrap();
  std::fs::create_dir_all(ws.join("empty_folder")).unwrap();
  std::fs::create_dir_all(ws.join("nested/empty_sub")).unwrap();

  let list = list_workspace_files_in(ws);
  assert_eq!(
    list,
    vec![
      "empty_folder/".to_string(),
      "nested/empty_sub/".to_string(),
      "src/main.rs".to_string(),
    ]
  );

  // Verify cap marker appears ONLY past cap (2000)
  let temp2 = tempfile::tempdir().unwrap();
  let ws2 = temp2.path();
  for i in 0..2005 {
    std::fs::write(ws2.join(format!("file_{i:04}.txt")), "x").unwrap();
  }
  let list2 = list_workspace_files_in(ws2);
  assert_eq!(list2.len(), 2001);
  assert_eq!(list2[2000], "… more files not shown");
}

#[test]
fn build_output_is_hidden_from_the_tree_at_any_depth() {
  let ws = tempfile::tempdir().unwrap();
  let ws = ws.path();
  std::fs::create_dir_all(ws.join("projects/hello_world/main.dSYM/Contents/Resources")).unwrap();
  std::fs::write(ws.join("projects/hello_world/main.dSYM/Contents/Info.plist"), "x").unwrap();
  std::fs::write(ws.join("projects/hello_world/main.rs"), "fn main() {}").unwrap();
  std::fs::create_dir_all(ws.join("projects/hello_cargo/target/debug")).unwrap();
  std::fs::write(ws.join("projects/hello_cargo/target/CACHEDIR.TAG"), "Signature").unwrap();
  std::fs::write(ws.join("projects/hello_cargo/target/debug/hello_cargo"), "bin").unwrap();
  // A learner's own folder named `target` (no Cargo marker) still shows.
  std::fs::create_dir_all(ws.join("notes/target")).unwrap();
  std::fs::write(ws.join("notes/target/plan.md"), "x").unwrap();
  assert_eq!(
    list_workspace_files_in(ws),
    vec!["notes/target/plan.md".to_string(), "projects/hello_cargo/".to_string(), "projects/hello_world/main.rs".to_string()],
  );
}

#[test]
fn a_failed_runs_output_is_kept_at_one_fixed_place_and_capped_at_its_end() {
  let ws = std::env::temp_dir().join(format!("last_run_{}", std::process::id()));
  let _ = std::fs::remove_dir_all(&ws);
  std::fs::create_dir_all(&ws).unwrap();
  save_last_run_in(&ws, "Traceback (most recent call last):\nNameError: name 'untis' is not defined\n").unwrap();
  let kept = std::fs::read_to_string(ws.join(LAST_RUN)).unwrap();
  assert!(kept.ends_with("NameError: name 'untis' is not defined\n"));
  // Longer than the cap: the end is kept, where Python prints the traceback, and a character is never split.
  let long = format!("{}é{}", "x".repeat(300 * 1024), "\nKeyError: 'vendor_id'\n");
  save_last_run_in(&ws, &long).unwrap();
  let kept = std::fs::read_to_string(ws.join(LAST_RUN)).unwrap();
  assert!(kept.len() <= 256 * 1024 && kept.ends_with("KeyError: 'vendor_id'\n"));
  let _ = std::fs::remove_dir_all(&ws);
}

/// Delete My Data removes the crash reports with the learner's work, and turns Work offline back off with the other
/// settings; the downloaded components stay.
#[test]
fn delete_my_data_removes_the_crash_reports_and_the_offline_setting() {
  let t = tempfile::TempDir::new().unwrap();
  let base = t.path();
  let reports = base.join(crate::crash::DIR);
  let crash = crate::crash::Crash { kind: "A Rust panic in thread 'main'".into(), message: "boom".into(), location: None, stack: String::new() };
  crate::crash::write_report(&reports, &crash, "1", std::time::SystemTime::now(), &crate::crash::Redactor::new(&[], None)).unwrap();
  std::fs::create_dir_all(base.join("workspaces/python")).unwrap();
  std::fs::write(base.join("network.json"), r#"{"work_offline":true}"#).unwrap();
  crate::offline::init(base);
  assert!(crate::offline::is_offline());
  std::fs::create_dir_all(base.join("packs/python")).unwrap();
  remove_learner_data(base, base.join("workspaces")).unwrap();
  assert!(!reports.exists(), "the crash reports are gone");
  assert!(!base.join("workspaces").exists());
  assert!(!base.join("network.json").exists() && !crate::offline::is_offline());
  assert!(base.join("packs/python").exists(), "an installed pack stays");
}

/// Everything the Delete My Data dialog names is gone afterward, the learner's settings and what Journeyman recorded
/// about this computer included (the mentor model choices, the first-run records and the readiness profiles survived it
/// until 2026-11-16), and what the dialog says stays, stays. The app's log is removed by the command itself, from the
/// log folder, and is not under the app data folder this runs on.
#[test]
fn delete_my_data_leaves_nothing_the_dialog_names() {
  let t = tempfile::TempDir::new().unwrap();
  let base = t.path();
  let mut named: Vec<std::path::PathBuf> = vec![
    base.join("workspaces/python/main.py"),
    base.join("workspace/src/main.rs"),
    base.join("ledger/forest.json"),
    base.join("records/progress.json"),
    base.join(crate::crash::DIR).join("crash-1.json"),
    crate::mentor::provenance::log_path(base),
    base.join("network.json"),
    base.join("diagnostics/first-run.json"),
    base.join("diagnostics/first-run.prev.json"),
    base.join("readiness").join("profile-1763270000.json"),
    base.join("readiness").join("profile-1763280000.json"),
  ];
  // Every mentor setting the app declares, without a list kept here.
  named.extend(crate::mentor::settings::ALL.iter().map(|s| base.join(s.file())));
  let kept: Vec<std::path::PathBuf> = vec![
    base.join("activations/python.json"),
    base.join("packs/python/manifest.json"),
    base.join("packs/.seeds.json"),
    base.join(crate::workspace::root::ROOT_RECORD),
    base.join("toolchains/python/bin/python3"),
    base.join("models/mentor.gguf"),
  ];
  for path in named.iter().chain(kept.iter()) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, "{}").unwrap();
  }
  remove_learner_data(base, base.join("workspaces")).unwrap();
  let left: Vec<_> = named.iter().filter(|p| p.exists()).collect();
  assert!(left.is_empty(), "Delete My Data left what the dialog says it deletes: {left:?}");
  assert!(!base.join("readiness").exists(), "the emptied readiness folder goes too");
  for path in &kept {
    assert!(path.exists(), "{} is not the learner's data and stays", path.display());
  }
}

/// Delete My Data removes the log of the mentor's answers, which holds their text (it sits beside the folders, not in
/// one, and survived Delete My Data until 2026-11-08).
#[test]
fn delete_my_data_removes_the_log_of_the_mentors_answers() {
  let t = tempfile::TempDir::new().unwrap();
  let base = t.path();
  let log = crate::mentor::provenance::log_path(base);
  std::fs::write(&log, "{\"text\":\"an answer\"}\n").unwrap();
  remove_learner_data(base, base.join("workspaces")).unwrap();
  assert!(!log.exists(), "the mentor's answers are gone with the learner's data");
}

/// Delete My Data removes the witness key with the device key: both are in the ledger folder, so the next
/// countersignature comes from a new key, and the ones already sent still verify by the key each carries.
#[test]
fn delete_my_data_removes_the_witness_key() {
  let t = tempfile::TempDir::new().unwrap();
  let base = t.path();
  let ledger = base.join("ledger");
  crate::ledger::witness_key::load_or_create(&ledger).unwrap();
  let path = crate::ledger::witness_key::witness_key_path(&ledger);
  assert!(path.exists());
  remove_learner_data(base, base.join("workspaces")).unwrap();
  assert!(!path.exists(), "the witness key is gone with the record");
}

/// The app's plumbing folders under `.journeyman` are made by the app, which runs unconfined: a link a learner's
/// program left at `.journeyman` (or at `.journeyman/tmp`) is removed and a real folder made, so nothing is created
/// or written in the folder the link named.
#[cfg(unix)]
#[test]
fn plumbing_folders_are_never_made_through_a_link() {
  let ws = unique_dir("plumbing_ws");
  let outside = unique_dir("plumbing_outside");
  std::os::unix::fs::symlink(&outside, ws.join(".journeyman")).unwrap();
  let tmp = plumbing_dir(&ws, ".journeyman/tmp").unwrap();
  assert_eq!(tmp, ws.join(".journeyman").join("tmp"));
  assert!(!ws.join(".journeyman").symlink_metadata().unwrap().file_type().is_symlink(), "the link was replaced");
  assert!(tmp.is_dir());
  assert!(std::fs::read_dir(&outside).unwrap().next().is_none(), "nothing was made where the link pointed");
  std::os::unix::fs::symlink(&outside, ws.join(".journeyman/tmp2")).unwrap();
  assert!(plumbing_dir(&ws, ".journeyman/tmp2").unwrap().is_dir());
  assert!(std::fs::read_dir(&outside).unwrap().next().is_none());
  let _ = std::fs::remove_dir_all(&ws);
  let _ = std::fs::remove_dir_all(&outside);
}

/// A link that does not yet point at anything (the learner's program is about to write through it) must still be
/// followed by the check: its `..` target is applied first, so a new file outside the workspace is refused (F1).
#[cfg(unix)]
#[test]
fn a_dangling_link_that_would_land_outside_is_refused() {
  let root = unique_dir("dangling_outside");
  let ws = root.join("ws");
  std::fs::create_dir_all(&ws).unwrap();
  std::os::unix::fs::symlink("../outside/new.txt", ws.join("out_link")).unwrap();
  assert_eq!(contained_path(&ws, "out_link").unwrap_err(), "Journeyman's terminal works inside your workspace; ~ is your workspace.");
  assert!(write_redirect_output(&ws, "out_link", "data", false).is_err());
  assert!(!root.join("outside").exists(), "nothing was created beside the workspace");
  let _ = std::fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[test]
fn a_dangling_link_that_stays_inside_the_workspace_is_allowed_and_a_link_to_a_link_is_refused() {
  let ws = unique_dir("dangling_inside");
  std::os::unix::fs::symlink("later.txt", ws.join("soon")).unwrap();
  let canon_ws = ws.canonicalize().unwrap();
  assert_eq!(contained_path(&ws, "soon").unwrap(), canon_ws.join("later.txt"));
  // A dangling link whose target is itself a link: where a write lands would depend on a link never followed.
  std::os::unix::fs::symlink("/nonexistent-journeyman-target", ws.join("hop")).unwrap();
  std::os::unix::fs::symlink("hop", ws.join("chain")).unwrap();
  assert_eq!(contained_path(&ws, "chain").unwrap_err(), "Journeyman's terminal works inside your workspace; ~ is your workspace.");
  let _ = std::fs::remove_dir_all(&ws);
}

#[cfg(unix)]
#[test]
fn a_redirect_through_a_link_to_an_outside_folder_writes_nothing_there() {
  let root = unique_dir("redirect_link");
  let ws = root.join("ws");
  let outside = root.join("outside");
  std::fs::create_dir_all(&ws).unwrap();
  std::fs::create_dir_all(&outside).unwrap();
  std::os::unix::fs::symlink(&outside, ws.join("door")).unwrap();
  assert!(write_redirect_output(&ws, "door/leak.txt", "x", false).is_err());
  assert!(write_redirect_output(&ws, "door/leak.txt", "x", true).is_err());
  assert!(std::fs::read_dir(&outside).unwrap().next().is_none());
  let _ = std::fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[test]
fn the_apps_own_paths_refuse_a_link_anywhere_on_the_way_and_any_non_plain_component() {
  let root = unique_dir("no_link_path");
  let ws = root.join("ws");
  let outside = root.join("outside");
  std::fs::create_dir_all(ws.join("a")).unwrap();
  std::fs::create_dir_all(&outside).unwrap();
  std::os::unix::fs::symlink(&outside, ws.join("a/b")).unwrap();

  assert_eq!(no_link_path(&ws, "a/plain.txt").unwrap(), ws.join("a/plain.txt"));
  assert_eq!(no_link_path(&ws, "./a/plain.txt").unwrap(), ws.join("a/plain.txt"));
  assert!(no_link_path(&ws, "a/b").unwrap_err().contains("link"));
  assert!(no_link_path(&ws, "a/b/c.txt").unwrap_err().contains("link"));
  assert!(no_link_path(&ws, "../x").is_err());
  assert!(no_link_path(&ws, "/etc/passwd").is_err());

  // The plumbing folders take only plain components too.
  assert!(plumbing_dir(&ws, "../escape").is_err());
  assert!(plumbing_dir(&ws, "/abs").is_err());
  assert!(!root.join("escape").exists());
  let _ = std::fs::remove_dir_all(&root);
}

#[cfg(unix)]
#[test]
fn the_last_run_is_not_written_through_a_link_in_the_diagnostics_folder() {
  let root = unique_dir("last_run_link");
  let ws = root.join("ws");
  let outside = root.join("outside");
  std::fs::create_dir_all(ws.join(".journeyman")).unwrap();
  std::fs::create_dir_all(&outside).unwrap();
  std::os::unix::fs::symlink(&outside, ws.join(".journeyman/diagnostics")).unwrap();
  assert!(save_last_run_in(&ws, "Traceback").is_err());
  assert!(std::fs::read_dir(&outside).unwrap().next().is_none(), "nothing was written where the link pointed");
  let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn deleting_something_that_is_not_there_or_is_plumbing_is_refused() {
  let ws = tempfile::tempdir().unwrap();
  assert!(delete_workspace_file_in(ws.path(), "ghost.txt").unwrap_err().contains("does not exist"));
  std::fs::create_dir_all(ws.path().join(".journeyman")).unwrap();
  assert!(delete_workspace_file_in(ws.path(), ".journeyman").is_err());
  assert!(delete_workspace_file_in(ws.path(), "../x").is_err());
  assert!(ws.path().join(".journeyman").exists());
}

#[test]
fn a_leading_dot_or_an_oversized_path_is_refused_by_the_path_fence() {
  assert!(validate_workspace_rel_path(".hidden/file.txt").is_err());
  assert!(validate_workspace_rel_path(&"a".repeat(201)).is_err());
  assert!(validate_workspace_rel_path(&"a".repeat(200)).is_ok());
  assert!(validate_workspace_rel_path("src/ünïcode.rs").is_err());
  assert!(validate_workspace_rel_path("src/trailing/").is_err());
  // Backslashes are normalised by the terminal resolver but never accepted by the fence itself.
  assert_eq!(resolve_workspace_path("", "src\\main.rs").unwrap(), "src/main.rs");
  assert!(resolve_workspace_path("", "~/.cargo").is_err());
  assert!(resolve_workspace_path("src", "../../..").is_err());
}
