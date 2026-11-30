//! Machine-readable marking of the mentor's generated text, and a way to detect it (EU AI Act Art. 50(2)).
//!
//! Every answer the mentor gives is hashed (SHA-256 of its exact text) and the hash is signed with this device's key,
//! the same key and the same check as the practice record's (ledger/device_key.rs). The webview carries the result on
//! the message (machine-readable attributes) and on anything copied from it (an HTML flavour marked as
//! IPTC "trainedAlgorithmicMedia" with the signed provenance; the plain-text flavour stays clean, so pasted code runs).
//! A local log of the answers lets the app say later whether a piece of text came from its mentor, whole or as an
//! excerpt, and whether the signature still holds. Nothing leaves the computer.
//!
//! The words themselves also carry a statistical watermark (watermark.rs), which detection reports beside the log's
//! answer: it needs no log, so it also holds for text from another computer's mentor.
use super::watermark;
use crate::ledger::device_key;
use serde::{Deserialize, Serialize};
use crate::encoding::sha256_hex;
use std::io::Write;
use std::path::{Path, PathBuf};

pub const GENERATOR: &str = "Journeyman mentor";
/// IPTC's digital source type for content made by a trained model, the vocabulary C2PA and the Code of Practice use.
pub const DIGITAL_SOURCE_TYPE: &str = "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia";
/// Below this, a pasted excerpt is too short to say anything (a word or two appears in many texts).
const MIN_EXCERPT_CHARS: usize = 40;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Provenance {
  pub generator: String,
  pub digital_source_type: String,
  pub model: Option<String>,
  pub created: String,
  /// SHA-256 of the answer's exact text, hex.
  pub sha256: String,
  /// The signing public key and the signature over `sha256`, hex (device_key::signature_holds).
  pub key: String,
  pub sig: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Detection {
  pub found: bool,
  /// The pasted text is the whole answer, not an excerpt of it.
  pub whole: bool,
  pub provenance: Option<Provenance>,
  pub signature_valid: bool,
  /// The watermark in the words, whether or not the log has the text.
  pub watermark: watermark::Score,
}

#[derive(Serialize, Deserialize)]
struct LogLine {
  #[serde(flatten)]
  provenance: Provenance,
  text: String,
}

/// The log of the mentor's marked answers, kept so Help > Check AI-Generated Text can recognise them. It holds the
/// answers' text, so Delete My Data removes it (workspace/fs.rs, `remove_learner_data`).
pub(crate) fn log_path(base: &Path) -> PathBuf {
  base.join("ai-provenance.jsonl")
}

/// Whitespace collapsed and Markdown's emphasis and code marks dropped, fence lines (with their language tag) included,
/// so text that went through a clipboard, an editor, an email or a page that rendered the Markdown still matches.
fn normalize(text: &str) -> String {
  let unfenced: Vec<&str> = text.lines().filter(|l| !l.trim_start().starts_with("```")).collect();
  let plain: String = unfenced.join("\n").chars().filter(|c| *c != '*' && *c != '`').collect();
  plain.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Mark an answer: sign the hash of its exact text with the device key and add it to the local log.
pub fn mark(base: &Path, text: &str, model: Option<String>, created: String) -> Result<Provenance, String> {
  let ledger_dir = base.join("ledger");
  let key = device_key::load_or_create_device_key(&ledger_dir)?;
  let sha256 = sha256_hex(text);
  let (key, sig) = device_key::sign_hash(&sha256, &key, &ledger_dir)?;
  let provenance = Provenance {
    generator: GENERATOR.to_string(),
    digital_source_type: DIGITAL_SOURCE_TYPE.to_string(),
    model,
    created,
    sha256,
    key,
    sig,
  };
  std::fs::create_dir_all(base).map_err(|e| e.to_string())?;
  let line = serde_json::to_string(&LogLine { provenance: provenance.clone(), text: text.to_string() }).map_err(|e| e.to_string())?;
  let mut file = std::fs::OpenOptions::new().create(true).append(true).open(log_path(base)).map_err(|e| e.to_string())?;
  writeln!(file, "{line}").map_err(|e| e.to_string())?;
  Ok(provenance)
}

/// Whether `text` came from this app's mentor: the whole answer, or an excerpt of at least a sentence's length.
pub fn detect(base: &Path, text: &str) -> Detection {
  let wanted = normalize(text);
  let mark = watermark::detect(text);
  let none = Detection { found: false, whole: false, provenance: None, signature_valid: false, watermark: mark.clone() };
  if wanted.is_empty() {
    return none;
  }
  let Ok(log) = std::fs::read_to_string(log_path(base)) else { return none };
  let mut excerpt: Option<LogLine> = None;
  for line in log.lines().rev() {
    let Ok(entry) = serde_json::from_str::<LogLine>(line) else { continue };
    let answer = normalize(&entry.text);
    if answer == wanted {
      return found(entry, true, mark);
    }
    if excerpt.is_none() && wanted.chars().count() >= MIN_EXCERPT_CHARS && answer.contains(&wanted) {
      excerpt = Some(entry);
    }
  }
  excerpt.map(|e| found(e, false, mark)).unwrap_or(none)
}

fn found(entry: LogLine, whole: bool, watermark: watermark::Score) -> Detection {
  // The signature is checked against the logged text itself, so an edited log entry shows as invalid.
  let p = entry.provenance;
  let signature_valid = p.sha256 == sha256_hex(&entry.text) && device_key::signature_holds(&p.sha256, &p.key, &p.sig);
  Detection { found: true, whole, provenance: Some(p), signature_valid, watermark }
}

fn app_base(app: &tauri::AppHandle) -> Result<PathBuf, String> {
  use tauri::Manager;
  app.path().app_data_dir().map_err(|e| e.to_string())
}

/// Mark a mentor answer as it reaches the learner (useMentor.ts). `created` is the message's own timestamp.
#[tauri::command(async)]
pub fn mark_ai_text(app: tauri::AppHandle, text: String, model: Option<String>, created: String) -> Result<Provenance, String> {
  mark(&app_base(&app)?, &text, model, created)
}

/// Help > Check AI-Generated Text: whether pasted text came from this app's mentor.
#[tauri::command(async)]
pub fn detect_ai_text(app: tauri::AppHandle, text: String) -> Result<Detection, String> {
  Ok(detect(&app_base(&app)?, &text))
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn an_answer_is_marked_signed_and_found_again_whole_or_as_an_excerpt() {
    let dir = tempfile::tempdir().unwrap();
    let answer = "A list keeps its items in order, and the first one is at index 0, so the third is at index 2.";
    let p = mark(dir.path(), answer, Some("qwen3-4b".into()), "2026-10-22T12:00:00Z".into()).unwrap();
    assert_eq!(p.sha256, sha256_hex(answer));
    assert!(device_key::signature_holds(&p.sha256, &p.key, &p.sig));

    let whole = detect(dir.path(), &format!("  {}\n", answer.replace(", ", ",\n")));
    assert!(whole.found && whole.whole && whole.signature_valid);
    let part = detect(dir.path(), "the first one is at index 0, so the third is at index 2");
    assert!(part.found && !part.whole && part.signature_valid);
    // Copied out of a page that rendered the Markdown, without its marks.
    mark(dir.path(), "Zero-based indexing is a **design choice** that makes `lst[0]` the first item.", None, "2026-10-22T12:00:00Z".into()).unwrap();
    assert!(detect(dir.path(), "Zero-based indexing is a design choice that makes lst[0] the first item.").whole);
    // And a code block, whose rendered form has no fence lines and no language tag.
    mark(dir.path(), "Use `strip()`:\n```python\n\"  hi \".strip()\n```\nIt returns a new string.", None, "2026-10-22T12:00:00Z".into()).unwrap();
    assert!(detect(dir.path(), "Use strip():\n\"  hi \".strip()\nIt returns a new string.").whole);
    // Too short to mean anything, and text the mentor never wrote.
    assert!(!detect(dir.path(), "index 0").found);
    assert!(!detect(dir.path(), "A dictionary maps keys to values, and a key must be hashable.").found);
  }

  #[test]
  fn an_edited_log_entry_no_longer_verifies() {
    let dir = tempfile::tempdir().unwrap();
    let answer = "return ends the function and hands a value back to whoever called it.";
    mark(dir.path(), answer, None, "2026-10-22T12:00:00Z".into()).unwrap();
    let log = std::fs::read_to_string(log_path(dir.path())).unwrap();
    std::fs::write(log_path(dir.path()), log.replace("hands a value back", "hands a value over")).unwrap();
    let d = detect(dir.path(), "return ends the function and hands a value over to whoever called it.");
    assert!(d.found && !d.signature_valid);
  }
}
