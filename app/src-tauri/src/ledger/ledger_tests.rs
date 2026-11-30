use super::chain::{self, AppendInput, Forest, SessionRecord, WorkEvent, GENESIS};
use super::store;
use serde::Deserialize;

#[derive(Deserialize)]
struct Vector {
  record: serde_json::Value,
  canonical: String,
  content: String,
  hash: String,
  #[serde(rename = "contentId")]
  content_id: String,
}

fn vectors() -> Vec<Vector> {
  serde_json::from_str(include_str!("../../../src/ledger/__fixtures__/chain_vectors.json")).unwrap()
}

fn record_of(v: &Vector, hash: &str) -> SessionRecord {
  let mut value = v.record.clone();
  value["hash"] = serde_json::Value::String(hash.into());
  serde_json::from_value(value).unwrap()
}

#[test]
fn canonical_form_matches_the_typescript_vectors() {
  for v in vectors() {
    let r = record_of(&v, &v.hash);
    assert_eq!(chain::canonicalize(r.seq, r.started, r.ended, &r.chapter_id, &r.flow_hash, &r.events, &r.prev_hash), v.canonical);
    assert_eq!(chain::content_canonicalize(r.started, r.ended, &r.chapter_id, &r.flow_hash, &r.events), v.content);
    assert_eq!(chain::hash_record(&r), v.hash);
    assert_eq!(chain::compute_content_id(&r), v.content_id);
  }
}

#[test]
fn a_record_round_trips_through_the_file_format_unchanged() {
  for v in vectors() {
    let r = record_of(&v, &v.hash);
    let back: SessionRecord = serde_json::from_str(&serde_json::to_string(&r).unwrap()).unwrap();
    assert_eq!(back, r);
    // Integral timestamps are written as JS writes them, with no ".0".
    assert!(!serde_json::to_string(&r).unwrap().contains(".0,"));
  }
}

fn input(t: f64, kind: &str) -> AppendInput {
  AppendInput {
    started: t,
    ended: t + 1000.0,
    chapter_id: "ch01-03".into(),
    flow_hash: "abc".into(),
    events: vec![WorkEvent { kind: kind.into(), t, chapter_id: None, artifact_hash: None, detail: Some("x".into()), source: None }],
  }
}

#[test]
fn appended_sessions_chain_and_verify() {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  let a = store::append_at(&path, input(1.0e12, "quiz_graded")).unwrap();
  let b = store::append_at(&path, input(2.0e12, "quiz_graded")).unwrap();
  assert_eq!(a.prev_hash, GENESIS);
  assert_eq!(b.prev_hash, a.hash);
  assert_eq!(b.seq, 1.0);
  let file = store::load(&path).unwrap();
  let records = &file.lineages[&file.lineage_id];
  assert_eq!(records.len(), 2);
  assert!(chain::verify_chain(records).valid);
  assert_eq!(a.lineage_id.as_deref(), Some(file.lineage_id.as_str()));
}

#[test]
fn a_tampered_record_fails_verification() {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  store::append_at(&path, input(1.0e12, "quiz_graded")).unwrap();
  store::append_at(&path, input(2.0e12, "quiz_graded")).unwrap();
  let file = store::load(&path).unwrap();
  let mut records = file.lineages[&file.lineage_id].clone();
  records[0].events[0].detail = Some("y".into());
  let r = chain::verify_chain(&records);
  assert!(!r.valid);
  assert_eq!(r.broken_at, 0);
}

#[test]
fn the_webview_cannot_append_an_unknown_kind_or_an_empty_session() {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  assert!(store::append_at(&path, input(1.0e12, "hours_claimed")).is_err());
  let mut empty = input(1.0e12, "quiz_graded");
  empty.events.clear();
  assert!(store::append_at(&path, empty).is_err());
  assert!(!path.exists());
}

fn legacy_forest() -> (String, Forest) {
  let mut records: Vec<SessionRecord> = Vec::new();
  for v in vectors() {
    // Re-chain the vector records so they form one valid lineage, as the webview would have.
    let mut r = record_of(&v, "");
    r.seq = records.len() as f64;
    r.prev_hash = records.last().map(|p| p.hash.clone()).unwrap_or_else(|| GENESIS.into());
    r.hash = chain::hash_record(&r);
    records.push(r);
  }
  let id = "0123456789abcdef0123456789abcdef".to_string();
  let mut forest = Forest::new();
  forest.insert(id.clone(), records);
  (id, forest)
}

#[test]
fn adoption_keeps_the_webview_lineage_and_runs_once() {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  let (id, forest) = legacy_forest();
  let file = store::adopt_at(&path, Some(id.clone()), forest.clone()).unwrap();
  assert_eq!(file.lineage_id, id);
  assert!(chain::verify_chain(&file.lineages[&id]).valid);
  // New sessions extend the adopted chain.
  let next = store::append_at(&path, input(3.0e12, "quiz_graded")).unwrap();
  assert_eq!(next.prev_hash, forest[&id].last().unwrap().hash);
  assert!(chain::verify_chain(&store::load(&path).unwrap().lineages[&id]).valid);
  // A second adoption (a stale localStorage copy) changes nothing.
  let again = store::adopt_at(&path, Some("other".into()), Forest::new()).unwrap();
  assert_eq!(again.lineage_id, id);
  assert_eq!(again.lineages[&id].len(), forest[&id].len() + 1);
}

#[test]
fn an_import_may_extend_but_never_rewrite_this_devices_lineage() {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  let (id, forest) = legacy_forest();
  store::adopt_at(&path, Some(id.clone()), forest.clone()).unwrap();
  // Dropping a recorded session is refused.
  let mut shorter = forest.clone();
  shorter.get_mut(&id).unwrap().pop();
  assert!(store::replace_lineages_at(&path, shorter).is_err());
  // Adding another device's lineage is accepted.
  let mut wider = forest.clone();
  wider.insert("ffff".into(), forest[&id].clone());
  let file = store::replace_lineages_at(&path, wider).unwrap();
  assert_eq!(file.lineages.len(), 2);
}

#[test]
fn clearing_removes_the_ledger_and_the_lineage() {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  let first = store::append_at(&path, input(1.0e12, "quiz_graded")).unwrap();
  store::clear_at(&path).unwrap();
  assert!(!path.exists());
  let second = store::append_at(&path, input(1.0e12, "quiz_graded")).unwrap();
  assert_ne!(first.lineage_id, second.lineage_id);
  store::clear_at(&path).unwrap();
  store::clear_at(&path).unwrap(); // clearing an absent ledger is fine
}

#[test]
fn compile_outcomes_come_from_the_backend_and_the_rest_is_marked_reported() {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  let mut input = input(1.0e12, "flow_step");
  // The webview also claims a compile it did not witness, and tries to call its own event observed.
  input.events[0].source = Some("observed".into());
  input.events.push(WorkEvent { kind: "compile_ok".into(), t: 1.0e12 + 5.0, chapter_id: None, artifact_hash: None, detail: Some("test".into()), source: None });
  let seen = WorkEvent { kind: "compile_failed".into(), t: 1.0e12 + 2.0, chapter_id: None, artifact_hash: None, detail: Some("test".into()), source: Some("observed".into()) };
  let r = store::append_with(&path, input, vec![seen.clone()]).unwrap();
  let kinds: Vec<(&str, Option<&str>)> = r.events.iter().map(|e| (e.kind.as_str(), e.source.as_deref())).collect();
  assert_eq!(kinds, vec![("flow_step", Some("reported")), ("compile_failed", Some("observed"))]);
  assert!(chain::verify_chain(store::load(&path).unwrap().lineages.values().next().unwrap()).valid);
}

#[test]
fn a_record_without_sources_hashes_as_before() {
  // Records written before sources existed carry none; their canonical form must not change.
  for v in vectors() {
    let r = record_of(&v, &v.hash);
    if r.events.iter().all(|e| e.source.is_none()) {
      assert_eq!(chain::hash_record(&r), v.hash);
    }
  }
}

#[test]
fn every_appended_record_is_signed_by_this_devices_key() {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  let a = store::append_at(&path, input(1.0e12, "quiz_graded")).unwrap();
  let b = store::append_at(&path, input(2.0e12, "quiz_graded")).unwrap();
  assert_eq!(a.device_key, b.device_key, "one key per device");
  let file = store::load(&path).unwrap();
  let records = &file.lineages[&file.lineage_id];
  let report = super::device_key::verify(records);
  assert_eq!((report.signed, report.valid, report.unsigned), (2, 2, 0));
  assert!(chain::verify_chain(records).valid, "the signature is outside the canonical form");
}

#[test]
fn a_record_changed_after_signing_fails_its_signature() {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  store::append_at(&path, input(1.0e12, "quiz_graded")).unwrap();
  let file = store::load(&path).unwrap();
  let mut records = file.lineages[&file.lineage_id].clone();
  // Re-hash a rewritten record, as a forger would: the chain check alone would accept it.
  records[0].events[0].detail = Some("forged".into());
  records[0].hash = chain::hash_record(&records[0]);
  assert!(chain::verify_chain(&records).valid);
  assert_eq!(super::device_key::verify(&records).invalid_at, vec![0]);
}

/// A record's key and signature are text from outside, so the decoder reads them as the webview's does: digits only.
/// The standard parser would take `+a` for the byte 0x0a, which spelled a signature in a second way that the webview
/// refuses. Here a real signature is re-spelled that way, and it is refused.
#[test]
fn a_signature_spelled_with_a_plus_is_not_a_signature() {
  let key = ed25519_dalek::SigningKey::from_bytes(&[7u8; 32]);
  // Ed25519 signatures are deterministic, so hunt for a hash whose signature has a byte below 0x10 (a "0x" pair).
  let (hash, sig) = (0..200)
    .map(|i| {
      let hash = format!("{:064x}", i);
      let (_, sig) = super::device_key::file_sign(&hash, &key);
      (hash, sig)
    })
    .find(|(_, sig)| sig.as_bytes().chunks(2).any(|c| c[0] == b'0'))
    .expect("some signature has a byte below 0x10");
  let public = crate::encoding::hex(key.verifying_key().as_bytes());
  assert!(super::device_key::signature_holds(&hash, &public, &sig));
  let at = sig.as_bytes().chunks(2).position(|c| c[0] == b'0').unwrap() * 2;
  let mut respelled = sig.clone();
  respelled.replace_range(at..at + 1, "+");
  assert_eq!(u8::from_str_radix(&respelled[at..at + 2], 16), u8::from_str_radix(&sig[at..at + 2], 16), "same byte");
  assert!(!super::device_key::signature_holds(&hash, &public, &respelled), "a re-spelled signature is refused");
}

#[test]
fn records_from_before_device_keys_are_counted_unsigned() {
  let (_, forest) = legacy_forest();
  let records = forest.values().next().unwrap();
  let report = super::device_key::verify(records);
  assert_eq!((report.signed, report.unsigned), (0, records.len()));
}

/// The signed fixture the webview's verifier reads (deviceSignature.test.ts): three sessions, one
/// test key whose seed is in the file, session 1 unsigned. Ed25519 is deterministic, so re-signing
/// here must reproduce the fixture's bytes exactly; a record signed by this backend then verifies
/// in the webview, and a transcript signed elsewhere verifies here.
#[derive(Deserialize)]
struct SignedFixture {
  seed: String,
  #[serde(rename = "publicKey")]
  public_key: String,
  records: Vec<SessionRecord>,
}

fn signed_fixture() -> SignedFixture {
  serde_json::from_str(include_str!("../../../src/ledger/__fixtures__/signed_records.json")).unwrap()
}

fn unhex32(text: &str) -> [u8; 32] {
  crate::encoding::unhex::<32>(text).unwrap()
}

#[test]
fn the_signed_fixture_verifies_and_this_key_signs_the_same_bytes() {
  let fixture = signed_fixture();
  assert!(chain::verify_chain(&fixture.records).valid);
  let report = super::device_key::verify(&fixture.records);
  assert_eq!((report.signed, report.valid, report.unsigned), (2, 2, 1));
  assert!(report.invalid_at.is_empty());

  let key = ed25519_dalek::SigningKey::from_bytes(&unhex32(&fixture.seed));
  for r in fixture.records.iter().filter(|r| r.device_sig.is_some()) {
    let mut again = r.clone();
    super::device_key::sign(&mut again, &key);
    assert_eq!(again.device_key.as_deref(), Some(fixture.public_key.as_str()));
    assert_eq!(again.device_sig, r.device_sig, "the webview's fixture and this signer disagree");
  }
}

// ---------------------------------------------------------------- Secure Enclave keys (ECDSA P-256)
//
// A Secure Enclave device key signs with ECDSA P-256 (enclave.rs). The webview and this ledger must both verify
// such a record, so a second shared fixture holds the same three sessions with two signed by a P-256 test key.
// RFC 6979 makes P-256 signing deterministic here, so this test re-signs and requires the fixture's exact bytes.

const P256_FIXTURE: &str = "../src/ledger/__fixtures__/p256_records.json";

fn p256_sign(record: &mut SessionRecord, key: &p256::ecdsa::SigningKey) {
  use p256::ecdsa::signature::Signer as _;
  let sig: p256::ecdsa::Signature = key.sign(record.hash.as_bytes());
  let public = key.verifying_key().to_sec1_point(false);
  record.device_key = Some(public.as_bytes().iter().map(|b| format!("{b:02x}")).collect());
  record.device_sig = Some(sig.to_bytes().iter().map(|b| format!("{b:02x}")).collect());
}

fn p256_key(seed: &str) -> p256::ecdsa::SigningKey {
  p256::ecdsa::SigningKey::from_slice(&unhex32(seed)).unwrap()
}

/// Writes the fixture from the Ed25519 one, re-signed with a P-256 key: `cargo test write_p256_fixture -- --ignored`.
#[test]
#[ignore]
fn write_p256_fixture() {
  let fixture = signed_fixture();
  let seed = "5b1e6c3f0a9d84e27c61b0f3d2a49587e6c1b0a3f2d4e5c6b7a8091a2b3c4d5e";
  let key = p256_key(seed);
  let mut records = fixture.records.clone();
  for r in records.iter_mut().filter(|r| r.device_sig.is_some()) {
    p256_sign(r, &key);
  }
  let public: String = key.verifying_key().to_sec1_point(false).as_bytes().iter().map(|b| format!("{b:02x}")).collect();
  let doc = serde_json::json!({ "seed": seed, "publicKey": public, "records": records });
  std::fs::write(P256_FIXTURE, serde_json::to_string_pretty(&doc).unwrap() + "\n").unwrap();
}

#[test]
fn a_secure_enclave_signed_record_verifies_and_this_key_signs_the_same_bytes() {
  let fixture: SignedFixture = serde_json::from_str(include_str!("../../../src/ledger/__fixtures__/p256_records.json")).unwrap();
  assert!(chain::verify_chain(&fixture.records).valid);
  let report = super::device_key::verify(&fixture.records);
  assert_eq!((report.signed, report.valid, report.unsigned), (2, 2, 1));

  let key = p256_key(&fixture.seed);
  for r in fixture.records.iter().filter(|r| r.device_sig.is_some()) {
    let mut again = r.clone();
    p256_sign(&mut again, &key);
    assert_eq!(again.device_key.as_deref(), Some(fixture.public_key.as_str()));
    assert_eq!(again.device_sig, r.device_sig, "the webview's fixture and this signer disagree");
  }

  // A P-256 signature moved onto another record, or under another key, fails.
  let mut moved = fixture.records.clone();
  moved[0].device_sig = moved[2].device_sig.clone();
  assert_eq!(super::device_key::verify(&moved).invalid_at, vec![0]);
}

/// On a Mac with a Secure Enclave: the device key is made there, a record it signs verifies by the same rule the
/// webview uses, and the key survives a reload from its file (the sealed blob), which is what an unsigned build can
/// keep (measured 2026-10-13; a keychain-held key needs a signed app).
#[cfg(target_os = "macos")]
#[test]
fn the_secure_enclave_key_signs_records_that_verify_and_survives_a_reload() {
  if !super::enclave::available() {
    eprintln!("no Secure Enclave on this Mac; skipped");
    return;
  }
  let dir = tempfile::tempdir().unwrap();
  let key = super::device_key::load_or_create_device_key(dir.path()).unwrap();
  assert!(matches!(key, super::device_key::DeviceKey::Enclave { .. }), "a Mac with a Secure Enclave uses it");
  let mut records = signed_fixture().records;
  for r in records.iter_mut() {
    super::device_key::sign_with(r, &key, dir.path()).unwrap();
  }
  let report = super::device_key::verify(&records);
  assert_eq!((report.signed, report.valid), (3, 3));
  assert_eq!(records[0].device_key.as_ref().map(String::len), Some(130), "a 65-byte P-256 public key");

  // A second process would read the same file: the reloaded key is the same key.
  let again = super::device_key::load_or_create_device_key(dir.path()).unwrap();
  let mut r = records[0].clone();
  super::device_key::sign_with(&mut r, &again, dir.path()).unwrap();
  assert_eq!(r.device_key, records[0].device_key);
  assert!(super::device_key::verify(std::slice::from_ref(&r)).invalid_at.is_empty());
}

fn ledger_notices() -> Vec<crate::platform::quarantine::RecoveryNotice> {
  crate::platform::quarantine::peek_notices().into_iter().filter(|n| n.what == "your ledger").collect()
}

#[test]
fn each_replacement_of_the_ledger_keeps_the_file_it_replaces() {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  store::append_at(&path, input(1.0e12, "quiz_graded")).unwrap();
  assert!(!store::backup_path(&path).exists(), "the first write replaced nothing");
  store::append_at(&path, input(2.0e12, "quiz_graded")).unwrap();
  let backup: store::LedgerFile = serde_json::from_slice(&std::fs::read(store::backup_path(&path)).unwrap()).unwrap();
  assert_eq!(backup.lineages[&backup.lineage_id].len(), 1, "the backup is the ledger as it was before the second session");
  store::append_at(&path, input(3.0e12, "quiz_graded")).unwrap();
  let backup: store::LedgerFile = serde_json::from_slice(&std::fs::read(store::backup_path(&path)).unwrap()).unwrap();
  assert_eq!(backup.lineages[&backup.lineage_id].len(), 2);
}

/// forest.json damaged (a cut-off write, bit rot): the copy from before the last change is restored, the damaged file is
/// kept aside, the chain still verifies, and the learner is told.
#[test]
fn a_damaged_ledger_is_repaired_from_its_backup() {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  store::append_at(&path, input(1.0e12, "quiz_graded")).unwrap();
  store::append_at(&path, input(2.0e12, "quiz_graded")).unwrap();
  std::fs::write(&path, b"{\"version\":1,\"lineageId\":\"cut off").unwrap();

  let file = store::load(&path).expect("repaired from the backup");
  let records = &file.lineages[&file.lineage_id];
  assert_eq!(records.len(), 1, "the session before the damage");
  assert!(chain::verify_chain(records).valid);
  let on_disk: store::LedgerFile = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
  assert_eq!(on_disk.lineage_id, file.lineage_id, "the repaired file is the live one again");

  let aside: Vec<_> = std::fs::read_dir(path.parent().unwrap()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().starts_with("forest.json.corrupt-")).collect();
  assert_eq!(aside.len(), 1);
  assert!(ledger_notices().iter().any(|n| n.message.contains("copy saved before the last change was restored")));

  // Work continues on the repaired chain.
  let next = store::append_at(&path, input(3.0e12, "quiz_graded")).unwrap();
  assert_eq!(next.seq, 1.0);
}

/// With no usable copy the file is left exactly as it is and the load fails, saying so: no chain is started in silence.
#[test]
fn a_damaged_ledger_without_a_backup_is_left_untouched_and_says_so() {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  store::append_at(&path, input(1.0e12, "quiz_graded")).unwrap();
  std::fs::write(&path, b"not json").unwrap();
  let err = store::load(&path).unwrap_err();
  assert!(err.contains("no usable backup") && err.contains("left untouched"), "{err}");
  assert_eq!(std::fs::read(&path).unwrap(), b"not json");

  // A damaged backup does not help either, and is not mistaken for a ledger.
  std::fs::write(store::backup_path(&path), b"also not json").unwrap();
  assert!(store::load(&path).unwrap_err().contains("no usable backup"));
  assert_eq!(std::fs::read(&path).unwrap(), b"not json");
}

fn three_sessions() -> (std::path::PathBuf, tempfile::TempDir, Vec<SessionRecord>) {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  for i in 1..=3 {
    store::append_at(&path, input(i as f64 * 1.0e12, "quiz_graded")).unwrap();
  }
  let file = store::load(&path).unwrap();
  let records = file.lineages[&file.lineage_id].clone();
  (path, dir, records)
}

#[test]
fn a_chain_with_a_wrong_sequence_number_or_a_broken_link_is_reported_where_it_breaks() {
  let (_p, _d, records) = three_sessions();
  assert!(chain::verify_chain(&records).valid);

  let mut skipped = records.clone();
  skipped.remove(1);
  let r = chain::verify_chain(&skipped);
  assert!(!r.valid);
  assert_eq!(r.broken_at, 1);
  assert!(r.reason.unwrap().contains("seq"));

  let mut relinked = records.clone();
  relinked[2].prev_hash = GENESIS.into();
  let r = chain::verify_chain(&relinked);
  assert_eq!((r.valid, r.broken_at), (false, 2));
  assert!(r.reason.unwrap().contains("prevHash"));

  let mut reordered = records.clone();
  reordered.swap(0, 2);
  assert!(!chain::verify_chain(&reordered).valid);
  assert_eq!(chain::verify_chain(&[]).length, 0);
  assert!(chain::verify_chain(&[]).valid);
}

#[test]
fn a_rehashed_record_still_breaks_the_link_after_it() {
  let (_p, _d, mut records) = three_sessions();
  records[0].events[0].detail = Some("rewritten".into());
  records[0].hash = chain::hash_record(&records[0]);
  let r = chain::verify_chain(&records);
  assert!(!r.valid);
  assert_eq!(r.broken_at, 1, "the next record names the old hash");
}

#[test]
fn append_only_means_a_prefix_by_content_and_nothing_else() {
  let (_p, _d, records) = three_sessions();
  assert!(chain::is_prefix(&records[..2], &records));
  assert!(chain::is_prefix(&records, &records));
  assert!(chain::is_prefix(&[], &records));
  assert!(!chain::is_prefix(&records, &records[..2]), "a longer chain is not a prefix of a shorter one");
  let mut edited = records.clone();
  edited[1].events[0].detail = Some("other".into());
  assert!(!chain::is_prefix(&edited[..2], &records));
}

#[test]
fn oversized_sessions_and_fields_are_refused_without_touching_the_file() {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  let mut long_chapter = input(1.0e12, "quiz_graded");
  long_chapter.chapter_id = "c".repeat(100_000);
  assert!(store::append_at(&path, long_chapter).is_err());
  let mut long_detail = input(1.0e12, "quiz_graded");
  long_detail.events[0].detail = Some("d".repeat(100_000));
  assert!(store::append_at(&path, long_detail).is_err());
  let mut flood = input(1.0e12, "quiz_graded");
  let one = flood.events[0].clone();
  flood.events = vec![one; 100_000];
  assert!(store::append_at(&path, flood).is_err());
  assert!(!path.exists());
}

#[test]
fn a_session_with_one_bad_kind_among_good_ones_is_refused_whole() {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  let mut mixed = input(1.0e12, "quiz_graded");
  let mut bad = mixed.events[0].clone();
  bad.kind = "hours_claimed".into();
  mixed.events.push(bad);
  assert!(store::append_at(&path, mixed).unwrap_err().contains("unknown event kind"));
  assert!(!path.exists());
}

#[test]
fn the_webviews_compile_claims_are_dropped_and_its_other_events_are_marked_reported() {
  let ev = |kind: &str, t: f64, source: Option<&str>| WorkEvent { kind: kind.into(), t, chapter_id: None, artifact_hash: None, detail: None, source: source.map(str::to_string) };
  let reported = vec![ev("quiz_graded", 30.0, Some("observed")), ev("compile_ok", 20.0, None), ev("compile_failed", 25.0, None)];
  let observed = vec![ev("compile_failed", 10.0, Some("observed")), ev("compile_ok", 40.0, Some("observed"))];
  let (mut started, mut ended) = (25.0, 35.0);
  let out = super::observed::witnessed(reported, observed, &mut started, &mut ended);
  let shape: Vec<_> = out.iter().map(|e| (e.kind.as_str(), e.t, e.source.as_deref().unwrap())).collect();
  assert_eq!(
    shape,
    vec![("compile_failed", 10.0, "observed"), ("quiz_graded", 30.0, "reported"), ("compile_ok", 40.0, "observed")],
    "the webview's own source claim is overwritten, its compile claims dropped, and time order kept"
  );
  assert_eq!((started, ended), (10.0, 40.0), "the span grows to cover the backend's observations");
}

#[test]
fn the_span_of_a_session_never_shrinks_and_an_empty_one_leaves_it_alone() {
  let (mut started, mut ended) = (5.0, 50.0);
  let ev = WorkEvent { kind: "quiz_graded".into(), t: 20.0, chapter_id: None, artifact_hash: None, detail: None, source: None };
  super::observed::witnessed(vec![ev], vec![], &mut started, &mut ended);
  assert_eq!((started, ended), (5.0, 50.0));
  super::observed::witnessed(vec![], vec![], &mut started, &mut ended);
  assert_eq!((started, ended), (5.0, 50.0));
}

#[test]
fn only_backend_made_compile_outcomes_are_witnessed_kinds() {
  assert_eq!(super::observed::WITNESSED_KINDS, ["compile_ok", "compile_failed"]);
}

#[test]
fn a_ledger_file_that_is_not_json_is_an_error_and_is_never_replaced_by_a_new_chain() {
  let dir = tempfile::tempdir().unwrap();
  let path = store::ledger_path(dir.path());
  std::fs::create_dir_all(path.parent().unwrap()).unwrap();
  std::fs::write(&path, b"{ not json").unwrap();
  assert!(store::load(&path).is_err());
  assert!(store::append_at(&path, input(1.0e12, "quiz_graded")).is_err());
  assert_eq!(std::fs::read(&path).unwrap(), b"{ not json", "the damaged file is left as it was");
}

/// Every key file is owner-only from the moment it exists: written to a temporary file created with mode 0600 and
/// renamed into place, with nothing left behind. The device key was written world-readable (under the usual umask) and
/// then changed, with a failed change ignored; the Secure Enclave key's file was never changed at all.
#[cfg(unix)]
#[test]
fn key_files_are_owner_only_from_their_creation() {
  use std::os::unix::fs::PermissionsExt;
  let t = tempfile::TempDir::new().unwrap();
  let ledger = t.path().join("ledger");
  let mode = |p: &std::path::Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
  super::device_key::load_or_create(&ledger).unwrap();
  assert_eq!(mode(&super::device_key::key_path(&ledger)), 0o600);
  // The same write the Secure Enclave key's file goes through (macOS), here on any Unix.
  let enclave = super::device_key::enclave_key_path(&ledger);
  super::write_secret(&enclave, "04ab\nbeef\n").unwrap();
  assert_eq!(mode(&enclave), 0o600);
  assert_eq!(std::fs::read_to_string(&enclave).unwrap(), "04ab\nbeef\n");
  let names: Vec<_> = std::fs::read_dir(&ledger).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
  assert!(names.iter().all(|n| !n.ends_with(".tmp")), "no temporary file is left: {names:?}");
}
