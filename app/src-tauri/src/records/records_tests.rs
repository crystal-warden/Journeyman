use super::store::{self, MAX_DOC_BYTES};
use serde_json::{json, Map, Value};

fn docs(pairs: &[(&str, Value)]) -> Map<String, Value> {
  pairs.iter().map(|(k, v)| (k.to_string(), v.clone())).collect()
}

#[test]
fn a_document_round_trips() {
  let tmp = tempfile::tempdir().unwrap();
  let dir = store::records_dir(tmp.path());
  assert!(store::load_all_at(&dir).unwrap().is_empty());
  store::put_at(&dir, "flow_progress", &json!({"f1": 3})).unwrap();
  store::put_at(&dir, "guard_trail", &json!([{"a": 1}])).unwrap();
  store::put_at(&dir, "flow_progress", &json!({"f1": 4})).unwrap();
  let all = store::load_all_at(&dir).unwrap();
  assert_eq!(all.len(), 2);
  assert_eq!(all["flow_progress"], json!({"f1": 4}));
  assert_eq!(all["guard_trail"], json!([{"a": 1}]));
  assert!(!dir.join("flow_progress.json.tmp").exists());
}

#[test]
fn an_unknown_name_is_refused() {
  let tmp = tempfile::tempdir().unwrap();
  let dir = store::records_dir(tmp.path());
  assert!(store::put_at(&dir, "nope", &json!(1)).is_err());
  assert!(store::put_at(&dir, "../escape", &json!(1)).is_err());
  assert!(store::adopt_at(&dir, docs(&[("nope", json!(1))])).is_err());
  assert!(!dir.exists());
}

#[test]
fn an_oversize_document_is_refused_and_the_old_one_kept() {
  let tmp = tempfile::tempdir().unwrap();
  let dir = store::records_dir(tmp.path());
  store::put_at(&dir, "guard_trail", &json!(["kept"])).unwrap();
  let big = Value::String("x".repeat(MAX_DOC_BYTES));
  let err = store::put_at(&dir, "guard_trail", &big).unwrap_err();
  assert!(err.contains("guard_trail"), "{err}");
  assert_eq!(store::load_all_at(&dir).unwrap()["guard_trail"], json!(["kept"]));
}

#[test]
fn adopt_never_overwrites_and_is_idempotent() {
  let tmp = tempfile::tempdir().unwrap();
  let dir = store::records_dir(tmp.path());
  store::put_at(&dir, "flow_progress", &json!({"f1": 9})).unwrap();
  let first = store::adopt_at(&dir, docs(&[("flow_progress", json!({"f1": 1})), ("anchors", json!([1]))])).unwrap();
  assert_eq!(first["flow_progress"], json!({"f1": 9}));
  assert_eq!(first["anchors"], json!([1]));
  let again = store::adopt_at(&dir, docs(&[("anchors", json!([2]))])).unwrap();
  assert_eq!(again, first);
}

#[test]
fn clear_removes_everything_and_tolerates_none() {
  let tmp = tempfile::tempdir().unwrap();
  let dir = store::records_dir(tmp.path());
  store::clear_at(&dir).unwrap();
  store::put_at(&dir, "anchors", &json!([])).unwrap();
  store::clear_at(&dir).unwrap();
  assert!(!dir.exists());
  assert!(store::load_all_at(&dir).unwrap().is_empty());
}

mod snapshot_tests {
  use crate::records::snapshots::{self, manifest_hash};
  use std::collections::BTreeMap;

  fn files() -> BTreeMap<String, String> {
    BTreeMap::from([
      ("receive/src/main.rs".to_string(), "fn main() {\n    println!(\"café ✓ \\\"q\\\"\");\n}\n".to_string()),
      ("Cargo.toml".to_string(), "[workspace]\nmembers = [\"receive\"]\n".to_string()),
    ])
  }

  #[test]
  fn the_manifest_hash_matches_the_webviews() {
    // ledger/snapshot.ts manifestHash over the same two files (computed with the TypeScript code).
    assert_eq!(manifest_hash(&files()), "fb7a8c33310dad96cee56f419f8ad5a82a92573cb913f75a23b96a1234eea000");
  }

  #[test]
  fn a_snapshot_is_stored_once_under_its_hash_and_read_back() {
    let dir = tempfile::tempdir().unwrap();
    let hash = manifest_hash(&files());
    snapshots::put_at(dir.path(), &hash, files(), 1.0).unwrap();
    snapshots::put_at(dir.path(), &hash, files(), 2.0).unwrap(); // idempotent: not rewritten
    let got = snapshots::get_at(dir.path(), &hash).unwrap().unwrap();
    assert_eq!((got.files, got.t), (files(), 1.0));
    assert!(snapshots::get_at(dir.path(), &"0".repeat(64)).unwrap().is_none());
  }

  #[test]
  fn files_under_another_commits_name_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    assert!(snapshots::put_at(dir.path(), &"a".repeat(64), files(), 1.0).is_err());
    assert!(snapshots::put_at(dir.path(), "../escape", files(), 1.0).is_err());
  }

  #[test]
  fn an_oversize_snapshot_is_refused_with_its_size() {
    let dir = tempfile::tempdir().unwrap();
    let big = BTreeMap::from([("big.txt".to_string(), "x".repeat(snapshots::MAX_SNAPSHOT_BYTES + 1))]);
    let err = snapshots::put_at(dir.path(), &manifest_hash(&big), big, 1.0).unwrap_err();
    assert!(err.contains("MB"), "{err}");
  }

  #[test]
  fn clearing_removes_every_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let hash = manifest_hash(&files());
    snapshots::put_at(dir.path(), &hash, files(), 1.0).unwrap();
    snapshots::clear_at(dir.path()).unwrap();
    assert!(snapshots::get_at(dir.path(), &hash).unwrap().is_none());
    snapshots::clear_at(dir.path()).unwrap();
  }
}

/// One damaged document must not cost the learner the others, and must not be overwritten by the next save: it is set aside
/// with a time stamp, the rest load, and a notice names it.
#[test]
fn a_corrupt_document_is_set_aside_and_the_others_still_load() {
  let tmp = tempfile::tempdir().unwrap();
  let dir = store::records_dir(tmp.path());
  store::put_at(&dir, "flow_progress", &json!({"f1": 4})).unwrap();
  store::put_at(&dir, "guard_trail", &json!([{"a": 1}])).unwrap();
  store::put_at(&dir, "anchors", &json!([7])).unwrap();
  std::fs::write(dir.join("guard_trail.json"), b"{\"half\": [1, 2").unwrap(); // cut short, as a crash leaves it
  std::fs::write(dir.join("anchors.json"), [0xff, 0xfe, 0x00]).unwrap(); // not even text

  let all = store::load_all_at(&dir).unwrap();
  assert_eq!(all.len(), 1, "only the good document loads: {all:?}");
  assert_eq!(all["flow_progress"], json!({"f1": 4}));

  assert!(!dir.join("guard_trail.json").exists() && !dir.join("anchors.json").exists(), "the damaged files are no longer live");
  let aside: Vec<String> =
    std::fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.contains(".corrupt-")).collect();
  assert_eq!(aside.len(), 2, "{aside:?}");
  let kept = aside.iter().find(|n| n.starts_with("guard_trail.json.corrupt-")).expect("guard_trail set aside");
  assert_eq!(std::fs::read(dir.join(kept)).unwrap(), b"{\"half\": [1, 2", "its bytes are kept for recovery");

  let notices = crate::platform::quarantine::peek_notices();
  for name in ["guard_trail", "anchors"] {
    assert!(notices.iter().any(|n| n.what == "your progress" && n.message.contains(name) && n.message.contains(".corrupt-")), "{name}: {notices:?}");
  }

  // The next save of that name starts that record fresh and touches nothing else; the set-aside copy stays.
  store::put_at(&dir, "guard_trail", &json!([{"b": 2}])).unwrap();
  let all = store::load_all_at(&dir).unwrap();
  assert_eq!(all["flow_progress"], json!({"f1": 4}));
  assert_eq!(all["guard_trail"], json!([{"b": 2}]));
  assert!(dir.join(kept).exists());
}

#[test]
fn a_clean_load_queues_no_notice_for_these_documents() {
  let tmp = tempfile::tempdir().unwrap();
  let dir = store::records_dir(tmp.path());
  store::put_at(&dir, "countersignatures", &json!(["unique-clean-doc"])).unwrap();
  let before = crate::platform::quarantine::peek_notices().len();
  assert_eq!(store::load_all_at(&dir).unwrap()["countersignatures"], json!(["unique-clean-doc"]));
  let notices = crate::platform::quarantine::peek_notices();
  assert!(notices[before.min(notices.len())..].iter().all(|n| !n.message.contains("countersignatures")));
}
