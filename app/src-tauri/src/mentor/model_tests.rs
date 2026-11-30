//! Tests for `mentor_model.rs`.

use super::*;

#[tokio::test]
async fn test_download_file_stream_success() {
  let temp_dir = tempfile::tempdir().unwrap();
  let temp_file = temp_dir.path().join("test.part");
  let final_file = temp_dir.path().join("test.txt");

  let url = "https://huggingface.co/robots.txt";

  let progress_called = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
  let progress_called_clone = progress_called.clone();
  let res = download_file_stream(url, &temp_file, &final_file, None, &std::sync::atomic::AtomicBool::new(false), move |downloaded, total, percentage| {
    assert!(downloaded > 0);
    assert!(total > 0);
    assert!((0.0..=100.0).contains(&percentage));
    progress_called_clone.store(true, std::sync::atomic::Ordering::SeqCst);
  }).await;

  assert!(res.is_ok());
  assert!(final_file.exists());
  assert!(!temp_file.exists());
  assert!(progress_called.load(std::sync::atomic::Ordering::SeqCst));
}

#[test]
fn mentor_model_selection_spends_the_budget_and_floors_safely() {
  // The manifest is largest-first; selection takes the largest model that fits the
  // interactive budget and NEVER returns nothing — the floor entry serves any budget,
  // because the floor model is measured to run on the 8 GB tier.
  let floor = &MENTOR_MODELS[MENTOR_MODELS.len() - 1];
  assert_eq!(mentor_model_for(0.0, 0.0).id, floor.id, "a tiny budget still gets the floor model");
  assert_eq!(mentor_model_for(1000.0, 1000.0).params_b, MENTOR_MODELS[0].params_b, "a huge budget gets the largest entry");
  let mut last = f64::INFINITY;
  for model in MENTOR_MODELS {
    assert!(model.params_b <= last, "manifest must be ordered largest-first");
    last = model.params_b;
    assert_eq!(model.sha256.len(), 64, "{}: digest must be pinned", model.id);
  }
}

#[tokio::test]
async fn test_download_rejects_tampered_payload() {
  // The integrity check must REJECT content whose digest doesn't match, delete the partial file, and
  // never promote it to the final path. Without this, a compromised mirror or MITM hands us a binary
  // we then execute (toolchain, sidecar) or parse (GGUF).
  let temp_dir = tempfile::tempdir().unwrap();
  let temp_file = temp_dir.path().join("tampered.part");
  let final_file = temp_dir.path().join("tampered.bin");

  // A digest that cannot match whatever the URL actually serves.
  let wrong_hash = "0000000000000000000000000000000000000000000000000000000000000000";
  let res = download_file_stream(
    "https://huggingface.co/robots.txt",
    &temp_file,
    &final_file,
    Some(wrong_hash),
    &std::sync::atomic::AtomicBool::new(false),
    |_, _, _| {},
  )
  .await;

  assert!(res.is_err(), "a digest mismatch MUST fail the download");
  let msg = res.unwrap_err();
  assert!(msg.contains("Integrity check FAILED"), "unexpected error: {msg}");
  assert!(!final_file.exists(), "a tampered artifact must never reach the final path");
  assert!(!temp_file.exists(), "the partial download must be deleted on mismatch");
}

#[tokio::test]
async fn test_download_accepts_matching_digest() {
  // The other half of the contract: a CORRECT digest must still succeed, so the check can't be
  // trivially satisfied by rejecting everything. Fetch once to learn the real digest, then fetch
  // again asserting that digest is accepted.
  use sha2::{Digest, Sha256};
  let temp_dir = tempfile::tempdir().unwrap();
  let url = "https://huggingface.co/robots.txt";

  let first = temp_dir.path().join("a.txt");
  let res = download_file_stream(url, &temp_dir.path().join("a.part"), &first, None, &std::sync::atomic::AtomicBool::new(false), |_, _, _| {}).await;
  assert!(res.is_ok(), "baseline download failed: {res:?}");

  let mut h = Sha256::new();
  h.update(std::fs::read(&first).unwrap());
  let expected = format!("{:x}", h.finalize());

  let second = temp_dir.path().join("b.txt");
  let res2 = download_file_stream(
    url,
    &temp_dir.path().join("b.part"),
    &second,
    Some(&expected),
    &std::sync::atomic::AtomicBool::new(false),
    |_, _, _| {},
  )
  .await;

  assert!(res2.is_ok(), "a matching digest must be accepted, got: {res2:?}");
  assert!(second.exists(), "the verified artifact should be promoted to its final path");
}

/// Cancel stops the download at its next chunk, removes the partial file and never promotes anything.
#[tokio::test]
async fn a_cancelled_download_leaves_nothing_behind() {
  let temp_dir = tempfile::tempdir().unwrap();
  let (part, done) = (temp_dir.path().join("c.part"), temp_dir.path().join("c.txt"));
  let cancel = std::sync::atomic::AtomicBool::new(true);
  let res = download_file_stream("https://huggingface.co/robots.txt", &part, &done, None, &cancel, |_, _, _| {}).await;
  assert_eq!(res.unwrap_err(), crate::mentor::model::CANCELLED);
  assert!(!part.exists() && !done.exists());
}

#[test]
fn the_31b_goes_only_to_a_card_with_24_gb() {
  // A 24 GB card's budget (32B) and memory take Gemma 4 31B; shared memory with the same budget (a GB10 reports 90 GB)
  // and a 12 GB card keep the 4B, which answers there in a fifth of the time.
  assert_eq!(mentor_model_for(32.0, 24.0).id, "gemma-4-31b-it-qat-q4_0");
  assert_eq!(mentor_model_for(32.0, 0.0).id, "qwen3-4b-instruct-2507-q4km");
  assert_eq!(mentor_model_for(14.0, 12.0).id, "qwen3-4b-instruct-2507-q4km");
}

#[test]
fn an_outdated_model_is_offered_its_replacement_and_the_current_one_is_not() {
  let qwen4b = &MENTOR_MODELS[MENTOR_MODELS.len() - 1];
  let old = std::path::Path::new("/data/Qwen2.5-3B-Instruct-Q4_K_M.gguf");
  let current = std::path::Path::new("/data/Qwen3-4B-Instruct-2507-Q4_K_M.gguf");
  assert_eq!(upgrade_from(Some(old), qwen4b, false, true).as_deref(), Some("Qwen2.5-3B-Instruct-Q4_K_M.gguf"));
  assert_eq!(upgrade_from(Some(current), qwen4b, false, true), None);
  // No model at all is the ordinary download offer, a chosen path is the learner's, and the floor tier runs none.
  assert_eq!(upgrade_from(None, qwen4b, false, true), None);
  assert_eq!(upgrade_from(Some(old), qwen4b, true, true), None);
  assert_eq!(upgrade_from(Some(old), qwen4b, false, false), None);
}

#[test]
fn every_catalogue_model_has_a_size_and_a_download_that_cannot_fit_is_refused() {
  for m in MENTOR_MODELS {
    assert!(m.approx_bytes >= 1_000_000_000, "{} needs a size", m.id);
  }
  // The larger model needs more than the smaller one, and a disk with the smaller one's room cannot take it.
  let small = MENTOR_MODELS[MENTOR_MODELS.len() - 1].approx_bytes;
  let msg = crate::platform::shortfall_message("the mentor's model", MENTOR_MODELS[0].approx_bytes, small).unwrap();
  assert!(msg.contains("the mentor's model") && msg.contains("GB"), "{msg}");
}

/// A download whose connection drops part-way fails, and the partial file does not stay on the disk (a model's can be
/// gigabytes, and nothing reads it: the next attempt starts again from the first byte).
#[tokio::test]
async fn a_download_cut_off_part_way_leaves_no_partial_file() {
  use std::io::{Read, Write};
  let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
  let port = listener.local_addr().unwrap().port();
  let server = std::thread::spawn(move || {
    let (mut stream, _) = listener.accept().unwrap();
    let mut request = [0u8; 1024];
    let _ = stream.read(&mut request);
    // Promises 1 MB, sends 64 KB, and hangs up.
    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 1048576\r\nContent-Type: application/octet-stream\r\n\r\n");
    let _ = stream.write_all(&[7u8; 65536]);
  });
  let dir = tempfile::tempdir().unwrap();
  let part = dir.path().join("model.gguf.part");
  let done = dir.path().join("model.gguf");
  let res = download_file_stream(&format!("http://127.0.0.1:{port}/m.gguf"), &part, &done, None, &std::sync::atomic::AtomicBool::new(false), |_, _, _| {}).await;
  server.join().unwrap();
  assert!(res.is_err(), "a truncated body is a failed download");
  assert!(!part.exists(), "the partial file is removed");
  assert!(!done.exists());
}

/// An error page is not the model: a non-success answer fails at once, nothing is written and nothing is promoted.
#[tokio::test]
async fn a_server_error_page_is_refused_and_leaves_nothing_behind() {
  use std::io::{Read, Write};
  let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
  let port = listener.local_addr().unwrap().port();
  let server = std::thread::spawn(move || {
    let (mut stream, _) = listener.accept().unwrap();
    let mut request = [0u8; 1024];
    let _ = stream.read(&mut request);
    let body = b"<html>Not found</html>";
    let _ = stream.write_all(format!("HTTP/1.1 404 Not Found\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).as_bytes());
    let _ = stream.write_all(body);
  });
  let dir = tempfile::tempdir().unwrap();
  let (part, done) = (dir.path().join("m.part"), dir.path().join("m.gguf"));
  let res = download_file_stream(&format!("http://127.0.0.1:{port}/m.gguf"), &part, &done, None, &std::sync::atomic::AtomicBool::new(false), |_, _, _| {}).await;
  server.join().unwrap();
  assert!(res.unwrap_err().contains("404"), "the status is named");
  assert!(!part.exists() && !done.exists());
}

#[test]
fn a_model_is_found_by_its_file_name_in_any_folder_and_an_unknown_file_by_nothing() {
  let m = &MENTOR_MODELS[MENTOR_MODELS.len() - 1];
  let at = std::path::Path::new("/anywhere/at/all").join(m.file);
  assert_eq!(model_for_path(&at).map(|x| x.id), Some(m.id));
  assert!(model_for_path(std::path::Path::new("/data/some-other-model.gguf")).is_none());
  assert!(model_for_path(std::path::Path::new("/")).is_none());
}

#[test]
fn only_a_catalogue_model_has_a_documentation_page_and_it_is_https() {
  for m in MENTOR_MODELS {
    let url = docs_url_for(m.file).unwrap();
    assert!(url.starts_with("https://"), "{}: {url}", m.id);
  }
  let err = docs_url_for("../../etc/passwd").unwrap_err();
  assert!(err.contains("not a mentor model"), "{err}");
  assert!(docs_url_for("https://evil.example/page").is_err(), "the command takes a model, never an address");
  assert!(docs_url_for("").is_err());
}

#[test]
fn the_server_holds_the_model_in_its_tiers_memory_and_unloads_it_when_idle() {
  // A file the catalogue does not know gets the defaults; every model's arguments end with the idle sleep.
  let unknown = memory_args(std::path::Path::new("/data/unknown.gguf"));
  assert_eq!(&unknown[..DEFAULT_SERVER_ARGS.len()], DEFAULT_SERVER_ARGS);
  assert_eq!(&unknown[unknown.len() - 2..], ["--sleep-idle-seconds".to_string(), SLEEP_IDLE_SECONDS.to_string()]);
  for m in MENTOR_MODELS {
    let args = memory_args(&std::path::Path::new("/data").join(m.file));
    assert_eq!(args.len(), m.server_args.len() + 2, "{}", m.id);
    assert_eq!(args[args.len() - 2], "--sleep-idle-seconds");
  }
}

#[test]
fn a_replacement_chat_template_is_written_beside_the_model_once_and_only_for_models_that_need_one() {
  let dir = tempfile::tempdir().unwrap();
  for m in MENTOR_MODELS {
    let path = dir.path().join(m.file);
    let args = chat_template_args(&path);
    match m.chat_template.as_ref() {
      None => {
        assert!(args.is_empty(), "{} serves with its embedded template", m.id);
        assert!(ensure_chat_template(&path).is_none());
      }
      Some(t) => {
        let written = ensure_chat_template(&path).expect("written");
        assert_eq!(written, dir.path().join(t.template_name));
        assert_eq!(std::fs::read_to_string(&written).unwrap(), t.text);
        assert_eq!(args, vec!["--chat-template-file".to_string(), written.to_string_lossy().into_owned()]);
        // A stale copy on disk is replaced, never trusted.
        std::fs::write(&written, "tampered").unwrap();
        ensure_chat_template(&path).unwrap();
        assert_eq!(std::fs::read_to_string(&written).unwrap(), t.text);
      }
    }
  }
  let unknown = dir.path().join("unknown.gguf");
  assert!(chat_template_args(&unknown).is_empty() && ensure_chat_template(&unknown).is_none());
}

#[test]
fn a_model_that_is_served_but_belongs_to_no_catalogue_entry_is_offered_the_current_one() {
  let wanted = &MENTOR_MODELS[MENTOR_MODELS.len() - 1];
  let odd = std::path::Path::new("/data/hand-placed.gguf");
  assert_eq!(upgrade_from(Some(odd), wanted, false, true).as_deref(), Some("hand-placed.gguf"));
  assert_eq!(upgrade_from(Some(std::path::Path::new("/")), wanted, false, true), None, "a path with no file name offers nothing");
}
