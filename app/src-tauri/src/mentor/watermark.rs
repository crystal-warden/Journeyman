//! A statistical watermark in the mentor's words (EU AI Act Art. 50(2)), beside the
//! signed provenance in provenance.rs.
//!
//! A unigram green list (Zhao et al. 2023, "Provable Robust Watermarking for AI-Generated Text"): a keyed hash of a
//! lowercased word puts half of all words on the list, and while the mentor writes, every whole-word token of its model
//! whose word is green gets a fixed logit bias (llama-server's `logit_bias`), so it leans towards green words where it
//! had a near choice and is unchanged where it did not. Detection needs only the text: the share of its distinct words
//! that are green, as a z-score against the half that chance gives. It needs no model, no tokenizer and no log, works
//! the same for every model, and survives copying, reformatting and light editing, since each kept word still counts.
//!
//! The words code is made of are never biased and never counted, so a program's keywords and built-in names stay the
//! model's own choice, and nothing invisible is added to the text. The key is public: this marks text for anyone to
//! check, it is not a secret signature (provenance.rs signs).
//!
//! Measured on Qwen3-4B with the mentor evaluation: at the bias chosen here, answers pass the
//! evaluation as often as without it, the median answer scores z 3.5, and human prose (the course's own pages, in
//! pieces of 100 words) never reached the threshold.
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap};
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const KEY: &[u8] = b"journeyman-watermark-v1";
/// The share of words on the green list.
const GAMMA: f64 = 0.5;
/// Added to a green word's logit before temperature; the eval chose it (6.0: quality held, median z 3.5).
pub const DELTA: f32 = 6.0;
/// The z-score a text must reach to be called watermarked: chance gives it about 3 times in 100,000.
pub const THRESHOLD: f64 = 4.0;
/// Fewer distinct words than this cannot carry a reliable signal.
pub const MIN_WORDS: usize = 40;

/// Never biased and never counted: the keywords and built-in names of the languages the packs teach, SQL and the shell
/// commands they use. Kept in step with the measurement copy of this list.
const CODE_WORDS: &str = "
and as assert async await break class continue def del elif else except false finally for from global if import in is
lambda none nonlocal not or pass raise return true try while with yield match case self cls print len range int str float
bool list dict set tuple open input type isinstance enumerate zip map filter sorted sum min max abs round any all iter
next object super property staticmethod classmethod exception valueerror typeerror keyerror indexerror name main
fn let mut pub impl struct enum trait use mod crate where loop ref move dyn box vec string option some ok err result unwrap
const static unsafe extern
select insert update delete create table values into join on group order by having limit null
cd ls git pip python cargo npm echo cat mkdir rm cp mv
";

fn code_words() -> &'static BTreeSet<&'static str> {
  static WORDS: std::sync::OnceLock<BTreeSet<&'static str>> = std::sync::OnceLock::new();
  WORDS.get_or_init(|| CODE_WORDS.split_whitespace().collect())
}

/// Whether a lowercased word is on the green list.
pub fn green(word: &str) -> bool {
  let mut h = Sha256::new();
  h.update(KEY);
  h.update([0u8]);
  h.update(word.as_bytes());
  (h.finalize()[0] as f64) < 256.0 * GAMMA
}

/// The text without fenced code blocks and inline code, since code is not what is marked.
fn prose(text: &str) -> String {
  let mut out = String::with_capacity(text.len());
  let mut rest = text;
  while let Some(start) = rest.find("```") {
    out.push_str(&rest[..start]);
    out.push(' ');
    match rest[start + 3..].find("```") {
      Some(end) => rest = &rest[start + 3 + end + 3..],
      None => return strip_inline(&out),
    }
  }
  out.push_str(rest);
  strip_inline(&out)
}

fn strip_inline(text: &str) -> String {
  text.split('`').enumerate().filter(|(i, _)| i % 2 == 0).map(|(_, s)| s).collect::<Vec<_>>().join(" ")
}

/// The distinct lowercased words of two or more ASCII letters, without the code words.
fn distinct_words(text: &str) -> BTreeSet<String> {
  let lower = prose(text).to_ascii_lowercase();
  lower
    .split(|c: char| !c.is_ascii_lowercase())
    .filter(|w| w.len() >= 2 && !code_words().contains(w))
    .map(str::to_string)
    .collect()
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Score {
  /// Distinct words counted, and how many of them are green.
  pub words: usize,
  pub green: usize,
  pub z: f64,
  /// Enough words to tell, and z at or above the threshold.
  pub found: bool,
}

pub fn detect(text: &str) -> Score {
  let words = distinct_words(text);
  let n = words.len();
  let g = words.iter().filter(|w| green(w)).count();
  let z = if n == 0 { 0.0 } else { (g as f64 - GAMMA * n as f64) / (n as f64 * GAMMA * (1.0 - GAMMA)).sqrt() };
  Score { words: n, green: g, z: (z * 100.0).round() / 100.0, found: n >= MIN_WORDS && z >= THRESHOLD }
}

/// A token's word, when the token is a whole word with its leading space: byte-level BPE marks the space with "Ġ"
/// (Qwen, Llama), SentencePiece with "▁" (Gemma).
fn whole_word(token: &str) -> Option<&str> {
  let word = token.strip_prefix('\u{0120}').or_else(|| token.strip_prefix('\u{2581}'))?;
  (word.len() >= 2 && word.bytes().all(|b| b.is_ascii_alphabetic())).then_some(word)
}

/// The bias to send with a mentor request for the model in `gguf`: every green whole-word token, at DELTA.
pub fn bias_for_vocab(tokens: &[String]) -> Vec<(u32, f32)> {
  tokens
    .iter()
    .enumerate()
    .filter_map(|(id, t)| {
      let word = whole_word(t)?.to_ascii_lowercase();
      (!code_words().contains(word.as_str()) && green(&word)).then_some((id as u32, DELTA))
    })
    .collect()
}

/// The token strings of a GGUF model (its `tokenizer.ggml.tokens`), read from the file's header without loading it.
pub fn gguf_tokens(path: &Path) -> Result<Vec<String>, String> {
  let mut r = BufReader::new(std::fs::File::open(path).map_err(|e| e.to_string())?);
  let mut magic = [0u8; 4];
  r.read_exact(&mut magic).map_err(|e| e.to_string())?;
  if &magic != b"GGUF" {
    return Err("not a GGUF file".into());
  }
  let version = read_u32(&mut r)?;
  if version < 2 {
    return Err(format!("GGUF version {version} is not supported"));
  }
  let _tensors = read_u64(&mut r)?;
  let kvs = read_u64(&mut r)?;
  for _ in 0..kvs {
    let key = read_string(&mut r)?;
    let ty = read_u32(&mut r)?;
    if key == "tokenizer.ggml.tokens" {
      if ty != ARRAY || read_u32(&mut r)? != STRING {
        return Err("tokenizer.ggml.tokens is not an array of strings".into());
      }
      let n = read_u64(&mut r)?;
      return (0..n).map(|_| read_string(&mut r)).collect();
    }
    skip_value(&mut r, ty)?;
  }
  Err("the model has no token list".into())
}

const STRING: u32 = 8;
const ARRAY: u32 = 9;

fn read_bytes<R: Read>(r: &mut R, n: usize) -> Result<Vec<u8>, String> {
  let mut b = vec![0u8; n];
  r.read_exact(&mut b).map_err(|e| e.to_string())?;
  Ok(b)
}

fn read_u32<R: Read>(r: &mut R) -> Result<u32, String> {
  Ok(u32::from_le_bytes(read_bytes(r, 4)?.try_into().unwrap()))
}

fn read_u64<R: Read>(r: &mut R) -> Result<u64, String> {
  Ok(u64::from_le_bytes(read_bytes(r, 8)?.try_into().unwrap()))
}

fn read_string<R: Read>(r: &mut R) -> Result<String, String> {
  let n = read_u64(r)?;
  if n > 1 << 20 {
    return Err("a GGUF string longer than 1 MiB".into());
  }
  Ok(String::from_utf8_lossy(&read_bytes(r, n as usize)?).into_owned())
}

/// The size of a fixed-width GGUF value type, or None for a string or an array.
fn fixed_size(ty: u32) -> Result<Option<usize>, String> {
  Ok(match ty {
    0 | 1 | 7 => Some(1),
    2 | 3 => Some(2),
    4..=6 => Some(4),
    10..=12 => Some(8),
    STRING | ARRAY => None,
    _ => return Err(format!("unknown GGUF value type {ty}")),
  })
}

fn skip_value<R: Read>(r: &mut R, ty: u32) -> Result<(), String> {
  match fixed_size(ty)? {
    Some(n) => read_bytes(r, n).map(|_| ()),
    None if ty == STRING => read_string(r).map(|_| ()),
    None => {
      let elem = read_u32(r)?;
      let n = read_u64(r)?;
      match fixed_size(elem)? {
        Some(size) => {
          std::io::copy(&mut r.take(n * size as u64), &mut std::io::sink()).map_err(|e| e.to_string())?;
          Ok(())
        }
        None => (0..n).try_for_each(|_| skip_value(r, elem)),
      }
    }
  }
}

/// The bias per model file, computed once (reading a 150,000 to 260,000 token list takes a moment).
fn cache() -> &'static Mutex<HashMap<PathBuf, Vec<(u32, f32)>>> {
  #[allow(clippy::type_complexity)] // single internal cache static
  static CACHE: std::sync::OnceLock<Mutex<HashMap<PathBuf, Vec<(u32, f32)>>>> = std::sync::OnceLock::new();
  CACHE.get_or_init(Default::default)
}

/// The watermark bias for the mentor's model, as [token id, bias] pairs for `logit_bias`. `served` is the model file the
/// server says it runs (llama-server's /props); the bias is given only when that is the installed model, since token ids
/// mean nothing for another model. None otherwise, and the answer is still signed and logged, without the watermark.
#[tauri::command(async)]
pub fn watermark_bias(app: tauri::AppHandle, served: String) -> Option<Vec<(u32, f32)>> {
  let path = super::model::installed_model_path(&app)?;
  if Path::new(&served).file_name()? != path.file_name()? {
    return None;
  }
  bias_for_model(&path)
}

/// The watermark bias for the model file at `path`, read from its token list once and then kept. The mentor's answers
/// get it through `watermark_bias`; the mentor test (mentor_test.rs) asks it for the model under test.
pub fn bias_for_model(path: &Path) -> Option<Vec<(u32, f32)>> {
  if let Some(bias) = cache().lock().ok()?.get(path) {
    return Some(bias.clone());
  }
  let bias = bias_for_vocab(&gguf_tokens(path).ok()?);
  cache().lock().ok()?.insert(path.to_path_buf(), bias.clone());
  Some(bias)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_green_list_and_the_count_match_the_measurement_copy() {
    // The measurement copy, which the strength was chosen with, gives the same answers.
    for (word, want) in [("list", true), ("dictionary", true), ("function", false), ("value", true), ("the", false),
                         ("indexing", true), ("supplier", false), ("defect", true), ("error", true)] {
      assert_eq!(green(word), want, "{word}");
    }
    let s = detect("A list keeps its items in order, and the first one is at index 0. ```python\nfor x in items:\n    print(x)\n``` Use `len(items)` for the count.");
    assert_eq!((s.words, s.green), (9, 3));
    assert!(!s.found);
  }

  #[test]
  fn green_words_are_found_and_code_and_short_texts_are_not_counted() {
    let mut greens: Vec<String> = Vec::new();
    let mut n = 0u32;
    while greens.len() < 60 {
      let w: String = format!("w{n}").chars().map(|c| if c.is_ascii_digit() { (b'a' + c as u8 - b'0') as char } else { c }).collect();
      if green(&w) && !code_words().contains(w.as_str()) {
        greens.push(w);
      }
      n += 1;
    }
    let all_green = detect(&greens.join(" "));
    assert!(all_green.found && all_green.z > 7.0, "{all_green:?}");
    // The same words inside code count for nothing.
    assert_eq!(detect(&format!("```\n{}\n```", greens.join(" "))).words, 0);
    // Too few words to tell, however green.
    assert!(!detect(&greens[..20].join(" ")).found);
  }

  /// The texts the offline checker page (ai-compliance/checker) is held equal to. The test below checks the fixture
  /// still matches `detect`; `JM_WM_WRITE_VECTORS=1 cargo test --lib watermark` rewrites it after a change to the scheme.
  fn vector_texts() -> Vec<(&'static str, String)> {
    let words_by_green = |count: usize, want: bool| -> Vec<String> {
      let mut out = Vec::new();
      let mut n = 0u32;
      while out.len() < count {
        let w: String = format!("w{n}").chars().map(|c| if c.is_ascii_digit() { (b'a' + c as u8 - b'0') as char } else { c }).collect();
        if green(&w) == want && !code_words().contains(w.as_str()) {
          out.push(w);
        }
        n += 1;
      }
      out
    };
    let greens = words_by_green(60, true);
    let others = words_by_green(60, false);
    let mut mixed: Vec<String> = Vec::new();
    for i in 0..30 {
      mixed.push(greens[i].clone());
      mixed.push(others[i].clone());
    }
    let human = "A supplier who ships a pallet with damaged cartons is not automatically at fault, because the carrier, the dock \
                 and the warehouse crew all touch the goods before anyone counts a defect. We record where each carton was \
                 last seen, who signed for it and what the receiving clerk wrote down, and only then decide whether the \
                 claim belongs with the vendor, the freight company or our own building. Most disputes end there.";
    vec![
      ("all green words", greens.join(" ")),
      ("all green words in upper case", greens.join(" ").to_uppercase()),
      ("all green words with punctuation and newlines", greens.join(",\n  ")),
      ("all green words with repeats", format!("{0} {0} {0}", greens.join(" "))),
      ("all non-green words", others.join(" ")),
      ("alternating green and non-green", mixed.join(" ")),
      ("human prose", human.to_string()),
      ("green words only inside a fenced block", format!("```\n{}\n```", greens.join(" "))),
      ("green words inside inline code", greens.iter().map(|w| format!("`{w}`")).collect::<Vec<_>>().join(" ")),
      ("fenced block never closed", format!("{} ``` {}", others[..45].join(" "), greens.join(" "))),
      ("20 green words, too short", greens[..20].join(" ")),
      ("39 green words, one short of the minimum", greens[..39].join(" ")),
      ("40 green words, exactly the minimum", greens[..40].join(" ")),
      ("empty", String::new()),
      ("only punctuation and digits", "123 456 ... !!! 7-8-9".to_string()),
      ("single letters are not words", "a b c d e f g h i j k l m n o p q r s t u v w x y z".to_string()),
      ("code words only", "def return import class lambda while yield select insert cargo git".to_string()),
      ("non-ASCII letters split words", format!("caf\u{e9} na\u{ef}ve \u{1f600} \u{212a}elvin {} \u{130}stanbul stra\u{df}e", greens[..45].join(" "))),
      ("non-ASCII text only", "\u{4f60}\u{597d}\u{4e16}\u{754c} \u{43f}\u{440}\u{438}\u{432}\u{435}\u{442} \u{645}\u{631}\u{62d}\u{628}\u{627}".to_string()),
      ("hyphens, apostrophes and digits inside words", greens.iter().take(50).enumerate().map(|(i, w)| format!("{w}-{i} don't")).collect::<Vec<_>>().join(" ")),
      ("a mentor-style answer", "A list keeps its items in order, and the first one is at index 0. ```python\nfor x in items:\n    print(x)\n``` Use `len(items)` for the count.".to_string()),
    ]
  }

  #[test]
  fn the_checker_fixture_matches_the_detector() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ai-compliance/checker/vectors.json");
    let rows: Vec<serde_json::Value> = vector_texts()
      .into_iter()
      .map(|(name, text)| {
        let s = detect(&text);
        serde_json::json!({ "name": name, "text": text, "words": s.words, "green": s.green, "z": s.z, "found": s.found })
      })
      .collect();
    let fixture = serde_json::json!({
      "about": "Detector results from app/src-tauri/src/mentor/watermark.rs. ai-compliance/checker/index.html must give the same words, green count, z and found for every text. Rewrite with JM_WM_WRITE_VECTORS=1 cargo test --lib watermark.",
      "minWords": MIN_WORDS,
      "threshold": THRESHOLD,
      "vectors": rows,
    });
    let text = serde_json::to_string_pretty(&fixture).unwrap() + "\n";
    if std::env::var("JM_WM_WRITE_VECTORS").is_ok() {
      std::fs::create_dir_all(path.parent().unwrap()).unwrap();
      std::fs::write(&path, text).unwrap();
    } else {
      assert_eq!(std::fs::read_to_string(&path).expect("vectors.json missing"), text, "vectors.json is stale");
    }
  }

  #[test]
  fn the_bias_covers_green_whole_words_of_either_tokenizer_and_nothing_else() {
    let vocab: Vec<String> = ["\u{0120}dictionary", "\u{2581}value", "\u{0120}list", "\u{0120}the", "list", "\u{0120}return", "\u{0120}x", "\u{0120}a1", "\u{2581}Error"]
      .iter().map(|s| s.to_string()).collect();
    assert_eq!(bias_for_vocab(&vocab), vec![(0, DELTA), (1, DELTA), (8, DELTA)]);
  }

  /// On a real model: the same bias as the one the eval measured. `JM_WM_GGUF=<model.gguf>
  /// JM_WM_BIAS=<vbias-6.0.json from the watermark evaluation> cargo test --lib watermark -- --ignored`
  #[test]
  #[ignore]
  fn the_bias_for_a_real_model_is_the_one_measured() {
    let tokens = gguf_tokens(Path::new(&std::env::var("JM_WM_GGUF").unwrap())).unwrap();
    let measured: Vec<(u32, f32)> = serde_json::from_str(&std::fs::read_to_string(std::env::var("JM_WM_BIAS").unwrap()).unwrap()).unwrap();
    let mut ours = bias_for_vocab(&tokens);
    let mut theirs = measured;
    ours.sort_by_key(|p| p.0);
    theirs.sort_by_key(|p| p.0);
    assert_eq!(ours, theirs);
  }

  #[test]
  fn reads_the_token_list_from_a_gguf_header() {
    let mut f = Vec::new();
    f.extend(b"GGUF");
    f.extend(3u32.to_le_bytes());
    f.extend(0u64.to_le_bytes());
    f.extend(3u64.to_le_bytes());
    let s = |f: &mut Vec<u8>, v: &str| { f.extend((v.len() as u64).to_le_bytes()); f.extend(v.as_bytes()); };
    s(&mut f, "general.name"); f.extend(STRING.to_le_bytes()); s(&mut f, "tiny");
    s(&mut f, "tokenizer.ggml.scores"); f.extend(ARRAY.to_le_bytes()); f.extend(6u32.to_le_bytes()); f.extend(2u64.to_le_bytes()); f.extend([0u8; 8]);
    s(&mut f, "tokenizer.ggml.tokens"); f.extend(ARRAY.to_le_bytes()); f.extend(STRING.to_le_bytes()); f.extend(2u64.to_le_bytes());
    s(&mut f, "\u{0120}list"); s(&mut f, "ing");
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("tiny.gguf");
    std::fs::write(&path, f).unwrap();
    assert_eq!(gguf_tokens(&path).unwrap(), vec!["\u{0120}list".to_string(), "ing".to_string()]);
  }
}
