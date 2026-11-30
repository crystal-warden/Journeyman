//! Tests for removing a pack: exactly its three folders go (and with `delete_work`, its workspace), every refusal comes
//! before anything is deleted, links are never followed, and activations stay where they are.

use super::install::{activation_path, recover_interrupted, verify_and_extract_pack_for_app};
use super::install_tests::{lesson_text, signed_pack, test_key};
use super::remove::*;
use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use tempfile::TempDir;

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

fn listed(app: &Path) -> Vec<String> {
    let index: serde_json::Value = serde_json::from_str(&fs::read_to_string(app.join("packs").join("index.json")).unwrap()).unwrap();
    index["packs"].as_array().unwrap().iter().map(|p| p["id"].as_str().unwrap().to_string()).collect()
}

/// Two packs installed, `py` at its second version (so a version is kept for going back), each with a toolchain folder
/// and a workspace, beside the Practice Record, the record documents and an activation.
fn two_packs(t: &TempDir) -> (std::path::PathBuf, std::path::PathBuf) {
    let app = t.path().join("app");
    let ws = app.join("workspaces");
    for (file, id, version) in [("py1.jmpack", "py", "1.0.0"), ("py2.jmpack", "py", "1.1.0"), ("other.jmpack", "other", "1.0.0")] {
        let archive = signed_pack(t.path(), file, id, version, None, true);
        verify_and_extract_pack_for_app(&archive, &app, &test_key(), Some(0), None).unwrap();
    }
    assert!(app.join("packs").join(".previous").join("py").is_dir());
    for id in ["py", "other"] {
        write(&app.join("toolchains").join(id).join("vendor").join("crate.rs"), "vendored");
        write(&app.join("toolchains").join(id).join(".previous-vendor").join("crate.rs"), "kept");
        write(&app.join("toolchains").join(id).join("x86_64-unknown-linux-gnu").join("bin").join("tool"), "toolchain");
        write(&ws.join(id).join("main.py"), "print('mine')");
    }
    write(&app.join("ledger").join("ledger.json"), "{}");
    write(&app.join("records").join("flow_progress.json"), "{}");
    write(&activation_path(&app, "py").unwrap(), r#"{"pack_id":"py"}"#);
    (app, ws)
}

#[test]
fn removal_deletes_the_packs_three_folders_and_nothing_else() {
    let t = TempDir::new().unwrap();
    let (app, ws) = two_packs(&t);
    let none = BTreeSet::new();
    let size = pack_size_in(&app, Some(&ws), "py", &none).unwrap();
    assert!(size.installed && !size.bundled);
    let expected: u64 = pack_paths(&app, "py").iter().map(|p| tree_bytes(p)).sum();
    assert_eq!(size.bytes, expected);
    assert_eq!(size.work_bytes, "print('mine')".len() as u64);

    let freed = remove_pack_in(&app, Some(&ws), "py", false, &none).unwrap();
    assert_eq!(freed, expected, "the bytes freed are the ones measured before");
    for gone in pack_paths(&app, "py") {
        assert!(fs::symlink_metadata(&gone).is_err(), "{} should be gone", gone.display());
    }
    // Everything else stays: the other pack whole, the Practice Record, the records, the activation, both workspaces.
    assert_eq!(lesson_text(&app, "other"), "# lesson of 1.0.0");
    assert!(app.join("toolchains").join("other").join("vendor").join("crate.rs").is_file());
    assert!(app.join("toolchains").join("other").join(".previous-vendor").is_dir());
    assert!(app.join("ledger").join("ledger.json").is_file());
    assert!(app.join("records").join("flow_progress.json").is_file());
    assert!(activation_path(&app, "py").unwrap().is_file());
    assert!(ws.join("py").join("main.py").is_file());
    assert!(ws.join("other").join("main.py").is_file());
    assert_eq!(listed(&app), vec!["other".to_string()]);
    // Nothing set aside is left behind.
    let leftovers: Vec<_> = fs::read_dir(app.join("packs")).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with(".removing_")).collect();
    assert!(leftovers.is_empty());
}

#[test]
fn delete_work_also_removes_that_packs_workspace_and_no_other() {
    let t = TempDir::new().unwrap();
    let (app, ws) = two_packs(&t);
    let none = BTreeSet::new();
    let size = pack_size_in(&app, Some(&ws), "py", &none).unwrap();
    let freed = remove_pack_in(&app, Some(&ws), "py", true, &none).unwrap();
    assert_eq!(freed, size.bytes + size.work_bytes);
    assert!(!ws.join("py").exists());
    assert!(ws.join("other").join("main.py").is_file());
    assert!(app.join("ledger").join("ledger.json").is_file());
    assert!(app.join("records").join("flow_progress.json").is_file());
    assert!(activation_path(&app, "py").unwrap().is_file());
    // With no workspaces folder (the store build before one is chosen), there is no work to delete and removal works.
    let freed = remove_pack_in(&app, None, "other", true, &none).unwrap();
    assert!(freed > 0);
    assert!(ws.join("other").join("main.py").is_file());
}

#[test]
fn a_pack_not_installed_an_invalid_id_or_one_built_in_is_refused() {
    let t = TempDir::new().unwrap();
    let (app, ws) = two_packs(&t);
    let none = BTreeSet::new();
    // Not installed in app data: a pack placed for development lives in the webview's /packs/, never here.
    let err = remove_pack_in(&app, Some(&ws), "ghost", false, &none).unwrap_err();
    assert!(err.contains("not installed"), "{err}");
    for bad in ["", "..", "../py", "a/b", "_shell"] {
        let err = remove_pack_in(&app, Some(&ws), bad, true, &none).unwrap_err();
        assert!(err.contains("Invalid pack ID"), "{bad:?}: {err}");
        assert!(pack_size_in(&app, Some(&ws), bad, &none).is_err());
    }
    let bundled: BTreeSet<String> = ["py".to_string()].into();
    let err = remove_pack_in(&app, Some(&ws), "py", false, &bundled).unwrap_err();
    assert!(err.contains("built into the app"), "{err}");
    assert!(pack_size_in(&app, Some(&ws), "py", &bundled).unwrap().bundled);
    // Nothing was touched by any of them.
    assert_eq!(lesson_text(&app, "py"), "# lesson of 1.1.0");
    assert!(ws.join("py").join("main.py").is_file());
    assert_eq!(listed(&app), vec!["other".to_string(), "py".to_string()]);
}

#[cfg(unix)]
#[test]
fn a_folder_that_links_outside_app_data_is_refused_before_anything_is_deleted() {
    use std::os::unix::fs::symlink;
    let t = TempDir::new().unwrap();
    let (app, ws) = two_packs(&t);
    let none = BTreeSet::new();
    let outside = t.path().join("outside");
    write(&outside.join("precious.txt"), "not app data");
    // The toolchain folder is a link leading out: refused, and the pack itself is still installed.
    fs::remove_dir_all(app.join("toolchains").join("py")).unwrap();
    symlink(&outside, app.join("toolchains").join("py")).unwrap();
    let err = remove_pack_in(&app, Some(&ws), "py", false, &none).unwrap_err();
    assert!(err.contains("outside"), "{err}");
    assert!(outside.join("precious.txt").is_file());
    assert_eq!(lesson_text(&app, "py"), "# lesson of 1.1.0");
    // So is a workspace that leads out, when the work is to be deleted.
    fs::remove_file(app.join("toolchains").join("py")).unwrap();
    fs::remove_dir_all(ws.join("py")).unwrap();
    symlink(&outside, ws.join("py")).unwrap();
    assert!(remove_pack_in(&app, Some(&ws), "py", true, &none).unwrap_err().contains("outside"));
    assert!(outside.join("precious.txt").is_file());
    assert_eq!(lesson_text(&app, "py"), "# lesson of 1.1.0");
}

#[cfg(unix)]
#[test]
fn links_inside_a_pack_are_deleted_never_followed() {
    use std::os::unix::fs::symlink;
    let t = TempDir::new().unwrap();
    let (app, ws) = two_packs(&t);
    let none = BTreeSet::new();
    let outside = t.path().join("outside");
    write(&outside.join("precious.txt"), "not app data");
    symlink(&outside, app.join("packs").join("py").join("linked")).unwrap();
    symlink(outside.join("precious.txt"), app.join("toolchains").join("py").join("linked.txt")).unwrap();
    // A link counts as nothing: the size never reaches into what it points at.
    let before: u64 = pack_paths(&app, "py").iter().map(|p| tree_bytes(p)).sum();
    assert_eq!(remove_pack_in(&app, Some(&ws), "py", false, &none).unwrap(), before);
    assert!(outside.join("precious.txt").is_file());
    assert!(!app.join("packs").join("py").exists());
    // A pack folder that is itself a link within app data: the link goes, its target stays.
    let real = app.join("elsewhere-in-app-data");
    fs::rename(app.join("packs").join("other"), &real).unwrap();
    symlink(&real, app.join("packs").join("other")).unwrap();
    remove_pack_in(&app, Some(&ws), "other", false, &none).unwrap();
    assert!(fs::symlink_metadata(app.join("packs").join("other")).is_err());
    assert!(real.join("manifest.json").is_file());
}

#[test]
fn an_activation_survives_removal_and_reinstalling_finds_it() {
    let t = TempDir::new().unwrap();
    let (app, ws) = two_packs(&t);
    let path = activation_path(&app, "py").unwrap();
    let before = fs::read_to_string(&path).unwrap();
    remove_pack_in(&app, Some(&ws), "py", true, &BTreeSet::new()).unwrap();
    assert_eq!(fs::read_to_string(&path).unwrap(), before);
    let archive = signed_pack(t.path(), "again.jmpack", "py", "1.1.0", None, true);
    verify_and_extract_pack_for_app(&archive, &app, &test_key(), Some(0), None).unwrap();
    assert_eq!(lesson_text(&app, "py"), "# lesson of 1.1.0");
    assert_eq!(fs::read_to_string(&path).unwrap(), before);
}

#[cfg(all(feature = "paid-packs", not(feature = "app-store")))]
#[test]
fn a_bought_pack_is_unlocked_again_after_removal_and_reinstall() {
    use super::licensing::{load_activation_record, save_activation_record, ActivationRecord};
    let t = TempDir::new().unwrap();
    let (app, ws) = two_packs(&t);
    let record = ActivationRecord {
        pack_id: "py".into(),
        license_key_hash: "abc".into(),
        purchase_email: "buyer@example.com".into(),
        activated_at: "2026-10-30T00:00:00Z".into(),
        offline_unlock: false,
    };
    save_activation_record(&app, &record).unwrap();
    remove_pack_in(&app, Some(&ws), "py", false, &BTreeSet::new()).unwrap();
    let archive = signed_pack(t.path(), "again.jmpack", "py", "1.1.0", None, true);
    verify_and_extract_pack_for_app(&archive, &app, &test_key(), Some(0), None).unwrap();
    assert_eq!(load_activation_record(&app, "py"), Some(record));
}

#[cfg(all(feature = "paid-packs", not(feature = "app-store")))]
#[test]
fn an_activation_at_its_old_place_moves_to_the_activations_folder() {
    use super::licensing::{load_activation_record, ActivationRecord};
    let record = |id: &str| ActivationRecord {
        pack_id: id.into(),
        license_key_hash: "abc".into(),
        purchase_email: "buyer@example.com".into(),
        activated_at: "2026-10-30T00:00:00Z".into(),
        offline_unlock: true,
    };
    let t = TempDir::new().unwrap();
    let app = t.path().join("app");
    // In the installed pack's folder.
    let old = app.join("packs").join("py").join("activation.json");
    write(&old, &serde_json::to_string(&record("py")).unwrap());
    assert_eq!(load_activation_record(&app, "py"), Some(record("py")));
    assert!(!old.exists());
    let new = activation_path(&app, "py").unwrap();
    assert_eq!(serde_json::from_str::<ActivationRecord>(&fs::read_to_string(&new).unwrap()).unwrap(), record("py"));
    assert_eq!(load_activation_record(&app, "py"), Some(record("py")));
    // In the version kept aside, where an update made before the activation was carried across left it.
    let kept = app.join("packs").join(".previous").join("rs").join("activation.json");
    write(&kept, &serde_json::to_string(&record("rs")).unwrap());
    assert_eq!(load_activation_record(&app, "rs"), Some(record("rs")));
    assert!(!kept.exists() && activation_path(&app, "rs").unwrap().is_file());
    // A move that cannot happen (the activations folder cannot be made) keeps the old file and still reads it.
    let t2 = TempDir::new().unwrap();
    let app2 = t2.path().join("app");
    let old2 = app2.join("packs").join("py").join("activation.json");
    write(&old2, &serde_json::to_string(&record("py")).unwrap());
    write(&app2.join("activations"), "a file where the folder would go");
    assert_eq!(load_activation_record(&app2, "py"), Some(record("py")));
    assert!(old2.is_file(), "the activation is never lost to a failed move");
    assert_eq!(load_activation_record(&app2, "py"), Some(record("py")));
}

#[test]
fn a_removal_cut_short_is_finished_at_the_next_start() {
    let t = TempDir::new().unwrap();
    let (app, _) = two_packs(&t);
    // As a removal leaves it between setting the folder aside and deleting it (another process's name).
    let aside = app.join("packs").join(".removing_1_0_0");
    fs::create_dir(&aside).unwrap();
    fs::rename(app.join("packs").join("py"), aside.join("pack")).unwrap();
    fs::rename(app.join("packs").join(".previous").join("py"), aside.join("previous")).unwrap();
    let notes = recover_interrupted(&app);
    assert!(notes.iter().any(|n| n.contains(".removing_")), "{notes:?}");
    assert!(!aside.exists());
    // The kept version went aside with the pack, so it is not put back as the pack.
    assert!(!app.join("packs").join("py").exists());
    assert_eq!(listed(&app), vec!["other".to_string()]);
}
