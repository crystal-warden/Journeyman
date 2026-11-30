//! The hash-chained practice ledger, owned by the backend.
//!
//! This is a byte-for-byte port of `app/src/ledger/chain.ts`: the same canonical JSON, the same
//! SHA-256, the same GENESIS. A record written by the webview before the move verifies here, and a
//! record written here verifies in the webview's `verifyChain`, `transcript.ts` and `bundle.ts`.
//! The shared vectors in `ledger_tests.rs` (and `chain.vectors.test.ts`) pin that agreement.
//!
//! What moved, and why: the ledger was authored by the webview and kept in localStorage, so any
//! script in the page could rewrite it and the browser could evict it. Here the backend computes
//! every hash, chains every record, and writes the file; the webview can ask to append a session,
//! never hand over a finished record. That narrows who can author the chain to this process. It is
//! still the learner's machine: integrity-of-RECORD, not integrity-of-SOURCE (see chain.ts).

use serde::{Deserialize, Serialize, Serializer};
use crate::encoding::sha256_hex;
use std::collections::BTreeMap;

/// The genesis link: 64 zeros.
pub const GENESIS: &str = "0000000000000000000000000000000000000000000000000000000000000000";

/// JavaScript writes every number as a double and prints an integral one without a fraction, so
/// timestamps are `f64` here and serialize as integers when they are integral, as `JSON.stringify`
/// does. A record therefore round-trips through this file unchanged.
fn js_num<S: Serializer>(n: &f64, s: S) -> Result<S::Ok, S::Error> {
  if n.is_finite() && n.fract() == 0.0 && n.abs() < 1e15 {
    s.serialize_i64(*n as i64)
  } else {
    s.serialize_f64(*n)
  }
}

fn js_num_text(n: f64) -> String {
  if n.is_finite() && n.fract() == 0.0 && n.abs() < 1e15 {
    format!("{}", n as i64)
  } else {
    serde_json::to_string(&n).unwrap_or_else(|_| "null".into())
  }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkEvent {
  pub kind: String,
  #[serde(serialize_with = "js_num")]
  pub t: f64,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub chapter_id: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub artifact_hash: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub detail: Option<String>,
  /// Who saw it: `observed` (the backend ran the command and recorded its outcome) or `reported` (the
  /// webview says it happened: a quiz answer, a lesson step). Absent on records written before the
  /// backend witnessed anything; the canonical form includes it only when present, so those still verify.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub source: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRecord {
  #[serde(serialize_with = "js_num")]
  pub seq: f64,
  #[serde(serialize_with = "js_num")]
  pub started: f64,
  #[serde(serialize_with = "js_num")]
  pub ended: f64,
  pub chapter_id: String,
  pub flow_hash: String,
  pub events: Vec<WorkEvent>,
  pub prev_hash: String,
  pub hash: String,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub content_id: Option<String>,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub lineage_id: Option<String>,
  /// The public key of the device that wrote the record (device_key.rs), hex. Outside the canonical form.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub device_key: Option<String>,
  /// That device's Ed25519 signature over `hash`, hex. Outside the canonical form.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub device_sig: Option<String>,
}

/// A forest of lineages: one append-only chain per device, keyed by lineage id (sorted, as
/// `rootOfRoots` reads them).
pub type Forest = BTreeMap<String, Vec<SessionRecord>>;

/// What the webview may hand over: the session's span, identity and events. Never `seq`,
/// `prevHash`, `hash` or `contentId`; those are the backend's to compute.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppendInput {
  pub started: f64,
  pub ended: f64,
  pub chapter_id: String,
  pub flow_hash: String,
  pub events: Vec<WorkEvent>,
}

fn json_str(s: &str) -> String {
  // serde_json escapes exactly what JSON.stringify escapes for a well-formed string: `"`, `\`,
  // and the C0 controls (\b \f \n \r \t short forms, the rest as lowercase \u00xx).
  serde_json::to_string(s).expect("a str always serializes")
}

fn opt_str(s: &Option<String>) -> String {
  s.as_deref().map(json_str).unwrap_or_else(|| "null".into())
}

fn events_text(events: &[WorkEvent]) -> String {
  let parts: Vec<String> = events
    .iter()
    .map(|e| {
      let source = e.source.as_deref().map(|s| format!(",\"source\":{}", json_str(s))).unwrap_or_default();
      format!(
        "{{\"kind\":{},\"t\":{},\"chapterId\":{},\"artifactHash\":{},\"detail\":{}{}}}",
        json_str(&e.kind),
        js_num_text(e.t),
        opt_str(&e.chapter_id),
        opt_str(&e.artifact_hash),
        opt_str(&e.detail),
        source,
      )
    })
    .collect();
  format!("[{}]", parts.join(","))
}

/// `canonicalize` in chain.ts: the record's content plus `seq` and `prevHash`, fixed key order.
pub fn canonicalize(seq: f64, started: f64, ended: f64, chapter_id: &str, flow_hash: &str, events: &[WorkEvent], prev_hash: &str) -> String {
  format!(
    "{{\"seq\":{},\"started\":{},\"ended\":{},\"chapterId\":{},\"flowHash\":{},\"events\":{},\"prevHash\":{}}}",
    js_num_text(seq),
    js_num_text(started),
    js_num_text(ended),
    json_str(chapter_id),
    json_str(flow_hash),
    events_text(events),
    json_str(prev_hash),
  )
}

/// `contentCanonicalize` in chain.ts: content only, so the id is the same at any chain position.
pub fn content_canonicalize(started: f64, ended: f64, chapter_id: &str, flow_hash: &str, events: &[WorkEvent]) -> String {
  format!(
    "{{\"started\":{},\"ended\":{},\"chapterId\":{},\"flowHash\":{},\"events\":{}}}",
    js_num_text(started),
    js_num_text(ended),
    json_str(chapter_id),
    json_str(flow_hash),
    events_text(events),
  )
}

pub fn hash_record(r: &SessionRecord) -> String {
  sha256_hex(&canonicalize(r.seq, r.started, r.ended, &r.chapter_id, &r.flow_hash, &r.events, &r.prev_hash))
}

pub fn compute_content_id(r: &SessionRecord) -> String {
  sha256_hex(&content_canonicalize(r.started, r.ended, &r.chapter_id, &r.flow_hash, &r.events))
}

/// Chain a new session onto `records` and return it. The caller persists.
pub fn append(records: &[SessionRecord], input: AppendInput, lineage_id: &str) -> SessionRecord {
  let prev_hash = records.last().map(|r| r.hash.clone()).unwrap_or_else(|| GENESIS.into());
  let mut record = SessionRecord {
    seq: records.len() as f64,
    started: input.started,
    ended: input.ended,
    chapter_id: input.chapter_id,
    flow_hash: input.flow_hash,
    events: input.events,
    prev_hash,
    hash: String::new(),
    content_id: None,
    lineage_id: Some(lineage_id.into()),
    device_key: None,
    device_sig: None,
  };
  record.hash = hash_record(&record);
  record.content_id = Some(compute_content_id(&record));
  record
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyResult {
  pub valid: bool,
  pub broken_at: i64,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub reason: Option<String>,
  pub length: usize,
}

/// `verifyChain` in chain.ts: sequence, links, and each record's hash.
pub fn verify_chain(records: &[SessionRecord]) -> VerifyResult {
  let mut prev = GENESIS.to_string();
  let broken = |i: usize, reason: String| VerifyResult { valid: false, broken_at: i as i64, reason: Some(reason), length: records.len() };
  for (i, r) in records.iter().enumerate() {
    if r.seq != i as f64 {
      return broken(i, format!("seq {} at position {i}", js_num_text(r.seq)));
    }
    if r.prev_hash != prev {
      return broken(i, "prevHash does not match the previous record".into());
    }
    if hash_record(r) != r.hash {
      return broken(i, "record content does not match its hash".into());
    }
    prev = r.hash.clone();
  }
  VerifyResult { valid: true, broken_at: -1, reason: None, length: records.len() }
}

/// Whether `shorter` is a prefix of `longer` by content: the append-only test `mergeForest` uses.
pub fn is_prefix(shorter: &[SessionRecord], longer: &[SessionRecord]) -> bool {
  shorter.len() <= longer.len() && shorter.iter().zip(longer).all(|(a, b)| compute_content_id(a) == compute_content_id(b))
}
