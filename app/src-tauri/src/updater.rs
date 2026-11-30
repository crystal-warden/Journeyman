//! The direct download's self-updater (Cargo feature `updater`). The release build leaves the feature out, so it has no
//! updater and no Check for Updates item. This module is kept for a later release.
//!
//! The Mac App Store flavor must never update itself (Apple updates it), so `updater` and `app-store`
//! cannot be built together (`compile_error!` in `lib.rs`), and a build without the feature contains no
//! updater code at all: the plugin, its HTTP client and these commands are compiled out.
//!
//! Configuration is `plugins.updater` in `tauri.conf.json`: the minisign public key the update
//! manifest's signatures must verify against, and the HTTPS endpoints of the update manifest. No endpoint is
//! set up. The committed config holds an empty key and no endpoints, so even a build with the feature is a
//! no-op: nothing is checked, nothing is downloaded, and the reason is logged.
//!
//! What it does once configured: nothing until the learner asks. Help > Check for Updates calls `update_check`
//! (there is no check at startup, so the app never goes online on its own and "Journeyman sends
//! nothing on its own" stays literally true); when the manifest offers a newer version the learner decides.
//! Installing is `update_install`, which downloads, verifies the signature (the plugin refuses a bad one), installs
//! and restarts. Nothing is installed without that call.

/// Whether `plugins.updater` is configured enough to use: a public key that is not empty or a
/// placeholder, and at least one `https://` endpoint. Anything less is the "not configured" state, a
/// normal state for an unreleased build, never an error.
pub fn updater_configured(plugin_config: Option<&serde_json::Value>) -> Result<(), &'static str> {
  let Some(cfg) = plugin_config else {
    return Err("no plugins.updater section in tauri.conf.json");
  };
  let pubkey = cfg.get("pubkey").and_then(|v| v.as_str()).unwrap_or("").trim();
  if pubkey.is_empty() || pubkey.to_ascii_uppercase().contains("PLACEHOLDER") {
    return Err("plugins.updater.pubkey is empty (no update key has been generated yet)");
  }
  let endpoints: Vec<&str> = cfg
    .get("endpoints")
    .and_then(|v| v.as_array())
    .map(|a| a.iter().filter_map(|e| e.as_str()).collect())
    .unwrap_or_default();
  if endpoints.is_empty() {
    return Err("plugins.updater.endpoints is empty (no update manifest URL yet)");
  }
  if !endpoints.iter().all(|e| e.starts_with("https://")) {
    return Err("plugins.updater.endpoints must all be https:// URLs");
  }
  Ok(())
}

#[cfg(feature = "updater")]
mod enabled {
  use super::*;
  use tauri::Runtime;
  use tauri_plugin_updater::UpdaterExt;

  /// The plugin, registered on the builder. Its own webview commands are not granted to any window
  /// (no `updater:` permission in `capabilities/`); the app drives it from Rust through the commands
  /// below.
  pub fn plugin<R: Runtime>() -> tauri::plugin::TauriPlugin<R, tauri_plugin_updater::Config> {
    tauri_plugin_updater::Builder::new().build()
  }

  fn configured<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<(), &'static str> {
    updater_configured(app.config().plugins.0.get("updater"))
  }

  #[derive(Clone, serde::Serialize)]
  pub struct UpdateOffer {
    pub version: String,
    pub current_version: String,
    pub notes: Option<String>,
  }

  pub(super) async fn check<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<Option<UpdateOffer>, String> {
    crate::offline::refuse_if_offline(crate::offline::Purpose::Check)?;
    let update = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())?;
    Ok(update.map(|u| UpdateOffer { version: u.version, current_version: u.current_version, notes: u.body }))
  }

  /// Whether this build can update itself, and what it would install: `None` when not configured or
  /// up to date. Help > Check for Updates calls it.
  #[tauri::command]
  pub async fn update_check(app: tauri::AppHandle) -> Result<Option<UpdateOffer>, String> {
    configured(&app).map_err(|why| format!("updates are not configured in this build: {why}"))?;
    check(&app).await
  }

  /// Download, verify, install and restart. The learner's explicit choice; never called on its own.
  #[tauri::command]
  pub async fn update_install(app: tauri::AppHandle) -> Result<(), String> {
    configured(&app).map_err(|why| format!("updates are not configured in this build: {why}"))?;
    install(&app).await
  }

  pub(super) async fn install<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<(), String> {
    crate::offline::refuse_if_offline(crate::offline::Purpose::Download)?;
    let Some(update) = app.updater().map_err(|e| e.to_string())?.check().await.map_err(|e| e.to_string())? else {
      return Err("no update is available".into());
    };
    update.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    app.restart();
  }
}

#[cfg(feature = "updater")]
pub use enabled::*;

/// The updater's own signature check, run through the real plugin (`cargo test --lib --features updater`): a mock app
/// registers [`plugin`] with a test minisign key, a local HTTP server stands in for the release host, and
/// `Update::download` (the step `update_install` calls before anything is installed) must accept the genuine artifact
/// and refuse the same artifact with one byte changed, or one signed by another key. The keys are made here from fixed
/// test seeds in the minisign format `tauri signer generate` writes; no real key is involved.
#[cfg(all(test, feature = "updater"))]
mod signature_tests {
  use ed25519_dalek::Signer;
  use serde_json::json;
  use std::io::{Read, Write};
  use tauri_plugin_updater::UpdaterExt;

  fn b64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
      let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | (u32::from(*b) << (16 - 8 * i)));
      for i in 0..4 {
        out.push(if i <= chunk.len() { T[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
      }
    }
    out
  }

  /// A minisign key from a fixed seed: the signing half and its 8-byte key id.
  struct TestKey(ed25519_dalek::SigningKey, [u8; 8]);

  impl TestKey {
    fn new(seed: u8) -> Self {
      TestKey(ed25519_dalek::SigningKey::from_bytes(&[seed; 32]), [seed; 8])
    }

    /// `plugins.updater.pubkey` as Tauri expects it: the base64 of a minisign public key file.
    fn config_pubkey(&self) -> String {
      let mut bin = b"Ed".to_vec();
      bin.extend_from_slice(&self.1);
      bin.extend_from_slice(&self.0.verifying_key().to_bytes());
      b64(format!("untrusted comment: minisign public key\n{}\n", b64(&bin)).as_bytes())
    }

    /// The `signature` of an update manifest: the base64 of a minisign signature file over `data`.
    fn sign(&self, data: &[u8], version: &str) -> String {
      let sig = self.0.sign(data).to_bytes();
      let mut bin = b"Ed".to_vec();
      bin.extend_from_slice(&self.1);
      bin.extend_from_slice(&sig);
      let trusted = format!("timestamp:1700000000\tfile:journeyman.tar.gz\tversion:{version}");
      let global = self.0.sign(&[&sig[..], trusted.as_bytes()].concat()).to_bytes();
      b64(format!("untrusted comment: signature from tauri secret key\n{}\ntrusted comment: {trusted}\n{}\n", b64(&bin), b64(&global)).as_bytes())
    }
  }

  /// Serve `artifact` at `/artifact` and a manifest offering it, signed with `signature`, at `/latest.json`.
  fn serve(artifact: Vec<u8>, signature: String) -> String {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let manifest = json!({"version": "99.0.0", "url": format!("{base}/artifact"), "signature": signature}).to_string();
    std::thread::spawn(move || {
      for stream in listener.incoming() {
        let Ok(mut s) = stream else { continue };
        let mut req = Vec::new();
        let mut buf = [0u8; 1024];
        while !req.windows(4).any(|w| w == b"\r\n\r\n") {
          match s.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => req.extend_from_slice(&buf[..n]),
          }
        }
        let body = if String::from_utf8_lossy(&req).starts_with("GET /latest.json") { manifest.as_bytes().to_vec() } else { artifact.clone() };
        let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
        let _ = s.write_all(head.as_bytes()).and_then(|_| s.write_all(&body));
      }
    });
    format!("{base}/latest.json")
  }

  /// Check and download through the plugin as `update_install` does, with `trusted` as the compiled-in key.
  fn download(trusted: &TestKey, endpoint: String) -> Result<Vec<u8>, String> {
    let mut ctx = tauri::test::mock_context(tauri::test::noop_assets());
    ctx.config_mut().plugins.0.insert(
      "updater".into(),
      json!({"pubkey": trusted.config_pubkey(), "endpoints": [endpoint], "dangerousInsecureTransportProtocol": true}),
    );
    let app = tauri::test::mock_builder().plugin(super::plugin()).build(ctx).map_err(|e| e.to_string())?;
    tauri::async_runtime::block_on(async move {
      let updater = app.updater_builder().no_proxy().build().map_err(|e| e.to_string())?;
      let update = updater.check().await.map_err(|e| e.to_string())?.ok_or("no update offered")?;
      update.download(|_, _| {}, || {}).await.map_err(|e| e.to_string())
    })
  }

  #[test]
  fn a_genuine_update_verifies_and_a_tampered_or_foreign_one_is_refused() {
    let key = TestKey::new(7);
    let artifact = b"journeyman 99.0.0 update bundle".repeat(64);
    let signature = key.sign(&artifact, "99.0.0");

    assert_eq!(download(&key, serve(artifact.clone(), signature.clone())).unwrap(), artifact);

    let mut tampered = artifact.clone();
    tampered[100] ^= 1;
    let err = download(&key, serve(tampered, signature)).unwrap_err();
    assert!(err.to_lowercase().contains("signature"), "{err}");

    let foreign = TestKey::new(9);
    let err = download(&key, serve(artifact.clone(), foreign.sign(&artifact, "99.0.0"))).unwrap_err();
    assert!(!err.is_empty(), "a signature by another key is refused");
  }

  /// Working offline, the check and the install refuse with the plain reason before the plugin is asked, though a
  /// genuine update is waiting at the endpoint.
  #[test]
  fn working_offline_the_update_check_and_install_refuse() {
    let key = TestKey::new(7);
    let artifact = b"journeyman 99.0.0 update bundle".to_vec();
    let endpoint = serve(artifact.clone(), key.sign(&artifact, "99.0.0"));
    let mut ctx = tauri::test::mock_context(tauri::test::noop_assets());
    ctx.config_mut().plugins.0.insert(
      "updater".into(),
      json!({"pubkey": key.config_pubkey(), "endpoints": [endpoint], "dangerousInsecureTransportProtocol": true}),
    );
    let app = tauri::test::mock_builder().plugin(super::plugin()).build(ctx).unwrap();
    let handle = app.handle().clone();
    let _offline = crate::offline::OfflineForThisTest::on();
    let check = tauri::async_runtime::block_on(super::enabled::check(&handle)).err().expect("the check is refused");
    assert!(check.starts_with(crate::offline::OFFLINE_PREFIX), "{check}");
    let install = tauri::async_runtime::block_on(super::enabled::install(&handle)).unwrap_err();
    assert!(install.starts_with(crate::offline::OFFLINE_PREFIX), "{install}");
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use serde_json::json;

  #[test]
  fn the_committed_placeholder_is_not_configured() {
    // The shape tauri.conf.json ships: an empty key and no endpoints.
    let placeholder = json!({ "pubkey": "", "endpoints": [] });
    assert!(updater_configured(Some(&placeholder)).is_err());
    assert!(updater_configured(None).is_err());
    assert!(updater_configured(Some(&json!({ "pubkey": "REPLACE_WITH_PLACEHOLDER_KEY", "endpoints": ["https://x"] }))).is_err());
  }

  #[test]
  fn a_key_and_https_endpoints_are_configured() {
    let cfg = json!({ "pubkey": "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWdu", "endpoints": ["https://example.invalid/latest.json"] });
    assert!(updater_configured(Some(&cfg)).is_ok());
    let plain_http = json!({ "pubkey": "abc", "endpoints": ["http://example.invalid/latest.json"] });
    assert!(updater_configured(Some(&plain_http)).is_err());
    let no_endpoints = json!({ "pubkey": "abc" });
    assert!(updater_configured(Some(&no_endpoints)).is_err());
  }

  #[test]
  fn the_committed_config_carries_the_section_the_plugin_requires() {
    // With the feature on, the plugin refuses to start without plugins.updater.pubkey (a string), so
    // the section must exist even while it holds the placeholder.
    let conf: serde_json::Value =
      serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json parses");
    let section = conf.pointer("/plugins/updater").expect("plugins.updater exists");
    assert!(section.get("pubkey").map(|v| v.is_string()).unwrap_or(false));
    assert!(section.get("endpoints").map(|v| v.is_array()).unwrap_or(false));
  }
}
