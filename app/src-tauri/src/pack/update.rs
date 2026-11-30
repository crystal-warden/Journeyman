//! Pack updates, on the learner's request only. An installed pack's manifest may name where its releases are listed,
//! `"updates": {"url": "https://…/latest.json"}`; that file says the newest version and where its archive is:
//!
//! ```json
//! {"id": "python", "version": "1.1.0", "requires_app": "1.0.0",
//!  "archive": {"url": "https://…/python-1.1.0.jmpack", "sha256": "…", "size": 12345678}}
//! ```
//!
//! `latest.json` is not trusted for anything that matters: the archive it names must still carry our signature, its
//! signed manifest must be the pack and version `latest.json` promised, and that version must be newer than the
//! installed one, so a tampered listing can neither install a foreign pack nor move a learner back to an older one.
//! Nothing here runs without a network or without the learner asking; the previous version is kept for rollback.
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::install::{installed_pack_version, read_archive_pack_info, verify_and_extract_pack_for_app};
use super::version;

/// The most an update archive may be: a pack is curriculum and test files, not a toolchain.
const MAX_ARCHIVE_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct LatestArchive {
  pub url: String,
  pub sha256: String,
  #[serde(default)]
  pub size: Option<u64>,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct Latest {
  pub id: String,
  pub version: String,
  #[serde(default)]
  pub requires_app: Option<String>,
  pub archive: LatestArchive,
}

/// What a check found, for the Library to say.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct UpdateCheck {
  pub pack: String,
  pub installed: Option<String>,
  pub available: Option<String>,
  /// `none` (no update address), `current`, `available`, `needs-newer-app`.
  pub status: String,
  pub requires_app: Option<String>,
}

/// The update address an installed pack declares; only `https://` is followed.
pub fn update_url(app_data_dir: &Path, pack_id: &str) -> Option<String> {
  if !crate::workspace::valid_pack_id(pack_id) {
    return None;
  }
  let text = std::fs::read_to_string(app_data_dir.join("packs").join(pack_id).join("manifest.json")).ok()?;
  let m: serde_json::Value = serde_json::from_str(&text).ok()?;
  m.get("updates")?.get("url")?.as_str().filter(|u| u.starts_with("https://")).map(str::to_string)
}

/// Judge a listing against what is installed and this app (pure, so it is tested without a network).
pub fn judge(pack_id: &str, installed: Option<&str>, latest: &Latest, app_version: &str) -> UpdateCheck {
  let mut check = UpdateCheck {
    pack: pack_id.to_string(),
    installed: installed.map(str::to_string),
    available: Some(latest.version.clone()),
    status: "current".into(),
    requires_app: latest.requires_app.clone(),
  };
  if latest.id != pack_id {
    check.available = None;
    return check;
  }
  let newer = installed.map_or(true, |have| version::is_newer(&latest.version, have));
  if newer {
    check.status = if version::app_satisfies(latest.requires_app.as_deref(), app_version) { "available" } else { "needs-newer-app" }.into();
  }
  check
}

fn client() -> Result<reqwest::blocking::Client, String> {
  reqwest::blocking::Client::builder()
    .timeout(std::time::Duration::from_secs(60))
    .connect_timeout(std::time::Duration::from_secs(15))
    .user_agent(concat!("Journeyman/", env!("CARGO_PKG_VERSION")))
    .build()
    .map_err(|e| format!("Could not start the download: {e}"))
}

fn fetch_latest(url: &str) -> Result<Latest, String> {
  crate::offline::refuse_if_offline(crate::offline::Purpose::Check)?;
  let resp = client()?.get(url).send().map_err(|e| format!("Could not reach the pack's update address: {e}"))?;
  if !resp.status().is_success() {
    return Err(format!("The pack's update address answered {}", resp.status()));
  }
  // A listing is a few hundred bytes; refuse anything that is not.
  let mut body = Vec::new();
  resp.take(64 * 1024).read_to_end(&mut body).map_err(|e| format!("Could not read the update listing: {e}"))?;
  serde_json::from_slice(&body).map_err(|e| format!("The update listing is not valid: {e}"))
}

/// Download `url` to `dest`, refusing more than `MAX_ARCHIVE_BYTES`, and return its SHA-256.
fn download(url: &str, dest: &Path) -> Result<String, String> {
  crate::offline::refuse_if_offline(crate::offline::Purpose::Download)?;
  if !url.starts_with("https://") {
    return Err("The update's archive is not on an https:// address".into());
  }
  let mut resp = client()?.get(url).send().map_err(|e| format!("Could not download the update: {e}"))?;
  if !resp.status().is_success() {
    return Err(format!("The update download answered {}", resp.status()));
  }
  let mut out = std::fs::File::create(dest).map_err(|e| format!("Could not write the download: {e}"))?;
  let mut hasher = Sha256::new();
  let mut buf = vec![0u8; 64 * 1024];
  let mut total: u64 = 0;
  loop {
    let n = resp.read(&mut buf).map_err(|e| format!("The download stopped: {e}"))?;
    if n == 0 {
      break;
    }
    total += n as u64;
    if total > MAX_ARCHIVE_BYTES {
      return Err("The update is larger than a pack can be".into());
    }
    hasher.update(&buf[..n]);
    out.write_all(&buf[..n]).map_err(|e| format!("Could not write the download: {e}"))?;
  }
  out.flush().map_err(|e| format!("Could not write the download: {e}"))?;
  Ok(crate::encoding::hex(&hasher.finalize()))
}

/// Check one pack (blocking; the command runs it off the main thread).
pub fn check_in(app_data_dir: &Path, pack_id: &str, app_version: &str) -> Result<UpdateCheck, String> {
  if !crate::workspace::valid_pack_id(pack_id) {
    return Err(format!("Invalid pack ID: {pack_id:?}"));
  }
  let installed = installed_pack_version(app_data_dir, pack_id);
  let Some(url) = update_url(app_data_dir, pack_id) else {
    return Ok(UpdateCheck { pack: pack_id.into(), installed, available: None, status: "none".into(), requires_app: None });
  };
  let latest = fetch_latest(&url)?;
  Ok(judge(pack_id, installed.as_deref(), &latest, app_version))
}

/// Install a verified downloaded archive as the update `latest` promised: the signed manifest must be that pack and
/// version, and newer than what is installed. Split from the download so it is tested without a network.
pub fn install_downloaded(
  archive: &Path,
  digest: &str,
  latest: &Latest,
  app_data_dir: &Path,
  trust: &super::install::PackTrust,
  app_version: &str,
) -> Result<String, String> {
  if !digest.eq_ignore_ascii_case(&latest.archive.sha256) {
    return Err("The downloaded update does not match its listed checksum".into());
  }
  let info = read_archive_pack_info(archive, trust)?;
  if info.id != latest.id || info.version.as_deref() != Some(latest.version.as_str()) {
    return Err("The downloaded archive is not the version the listing named".into());
  }
  if let Some(have) = installed_pack_version(app_data_dir, &info.id) {
    if !version::is_newer(&latest.version, &have) {
      return Err(format!("{} is not newer than the installed {have}", latest.version));
    }
  }
  verify_and_extract_pack_for_app(archive, app_data_dir, trust, None, Some(app_version))
}

/// Download and install the newest version of one pack (blocking).
pub fn update_in(app_data_dir: &Path, pack_id: &str, trust: &super::install::PackTrust, app_version: &str) -> Result<String, String> {
  if !crate::workspace::valid_pack_id(pack_id) {
    return Err(format!("Invalid pack ID: {pack_id:?}"));
  }
  let url = update_url(app_data_dir, pack_id).ok_or("This pack names no update address")?;
  let latest = fetch_latest(&url)?;
  if latest.id != pack_id {
    return Err("The update listing is for another pack".into());
  }
  let dir: PathBuf = app_data_dir.join("packs");
  std::fs::create_dir_all(&dir).map_err(|e| format!("Could not prepare the download: {e}"))?;
  let tmp = dir.join(format!(".{}.jmpack", super::install::staging_name(&format!("download-{pack_id}"))));
  let result = download(&latest.archive.url, &tmp).and_then(|digest| install_downloaded(&tmp, &digest, &latest, app_data_dir, trust, app_version));
  let _ = std::fs::remove_file(&tmp);
  result.map(|_| latest.version)
}

#[tauri::command]
pub async fn check_pack_update(app: tauri::AppHandle, pack_id: String) -> Result<UpdateCheck, String> {
  use tauri::Manager;
  let dir = app.path().app_data_dir().map_err(|e| format!("Failed resolving app data directory: {e}"))?;
  let app_version = app.package_info().version.to_string();
  tauri::async_runtime::spawn_blocking(move || check_in(&dir, &pack_id, &app_version)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn install_pack_update(app: tauri::AppHandle, pack_id: String) -> Result<String, String> {
  use tauri::Manager;
  let dir = app.path().app_data_dir().map_err(|e| format!("Failed resolving app data directory: {e}"))?;
  let trust = super::install::get_pack_trust()?;
  let app_version = app.package_info().version.to_string();
  tauri::async_runtime::spawn_blocking(move || update_in(&dir, &pack_id, &trust, &app_version)).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
  use super::*;

  fn latest(id: &str, v: &str, req: Option<&str>) -> Latest {
    Latest { id: id.into(), version: v.into(), requires_app: req.map(str::to_string), archive: LatestArchive { url: "https://x/a.jmpack".into(), sha256: "00".into(), size: None } }
  }

  #[test]
  fn a_listing_is_judged_against_the_install_and_the_app() {
    assert_eq!(judge("py", Some("1.0.0"), &latest("py", "1.1.0", None), "1.0.0").status, "available");
    assert_eq!(judge("py", Some("1.1.0"), &latest("py", "1.1.0", None), "1.0.0").status, "current");
    assert_eq!(judge("py", Some("1.2.0"), &latest("py", "1.1.0", None), "1.0.0").status, "current", "never backwards");
    assert_eq!(judge("py", Some("1.0.0"), &latest("py", "1.1.0", Some("2.0.0")), "1.0.0").status, "needs-newer-app");
    let foreign = judge("py", Some("1.0.0"), &latest("rust", "9.0.0", None), "1.0.0");
    assert_eq!((foreign.status.as_str(), foreign.available), ("current", None));
  }

  #[test]
  fn update_addresses_must_be_https() {
    let t = tempfile::TempDir::new().unwrap();
    let pack = t.path().join("packs").join("py");
    std::fs::create_dir_all(&pack).unwrap();
    std::fs::write(pack.join("manifest.json"), r#"{"id":"py","updates":{"url":"http://plain/latest.json"}}"#).unwrap();
    assert_eq!(update_url(t.path(), "py"), None);
    std::fs::write(pack.join("manifest.json"), r#"{"id":"py","updates":{"url":"https://ok/latest.json"}}"#).unwrap();
    assert_eq!(update_url(t.path(), "py").as_deref(), Some("https://ok/latest.json"));
    assert_eq!(check_in(t.path(), "none-here", "1.0.0").unwrap().status, "none");
    assert!(check_in(t.path(), "../etc", "1.0.0").is_err());
    assert_eq!(update_url(t.path(), "../py"), None);
  }

  #[test]
  fn a_pack_that_is_not_installed_is_offered_the_listing_and_a_listing_for_another_pack_offers_nothing() {
    let first = judge("py", None, &latest("py", "1.0.0", None), "1.0.0");
    assert_eq!((first.status.as_str(), first.installed, first.available.as_deref()), ("available", None, Some("1.0.0")));
    let blocked = judge("py", None, &latest("py", "1.0.0", Some("9.0.0")), "1.0.0");
    assert_eq!(blocked.status, "needs-newer-app");
    assert_eq!(blocked.requires_app.as_deref(), Some("9.0.0"));
    // A listing whose version does not parse is never newer than a working install.
    assert_eq!(judge("py", Some("1.0.0"), &latest("py", "banana", None), "1.0.0").status, "current");
  }

  #[test]
  fn an_archive_not_on_https_is_refused_before_any_connection() {
    let t = tempfile::TempDir::new().unwrap();
    let dest = t.path().join("a.jmpack");
    let err = download("http://example.invalid/a.jmpack", &dest).unwrap_err();
    assert!(err.contains("https://"), "{err}");
    assert!(download("file:///etc/passwd", &dest).is_err());
    assert!(!dest.exists(), "nothing was written");
  }

  #[test]
  fn an_update_for_a_pack_id_that_is_not_a_plain_name_is_refused() {
    let t = tempfile::TempDir::new().unwrap();
    let trust = super::super::install::PackTrust::single([1u8; 32]);
    assert!(update_in(t.path(), "../etc", &trust, "1.0.0").is_err());
    assert!(update_in(t.path(), "py", &trust, "1.0.0").unwrap_err().contains("no update address"));
  }
}
