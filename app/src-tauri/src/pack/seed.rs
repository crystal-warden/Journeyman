//! Bundled packs are seeds: the app ships signed `.jmpack` archives (resources `seed-packs/`) and installs them
//! through the same verified path as a pack a learner installs from a file, so the bundled pack and a downloaded one
//! are the same kind of thing and a later update can replace either (the app ships with Python inside,
//! and the pack is published on its own for updates).
//!
//! A seed is installed when its pack is not installed, or when it is newer than the installed one; each seed version
//! is applied once (`packs/.seeds.json`), so a learner who rolled a pack back is not moved forward again by the same
//! bundled version on the next launch. A seed too new for this app, or one that does not verify, is skipped and
//! logged, and the app goes on with whatever is installed.
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use super::install::{installed_pack_version, read_archive_pack_info, verify_and_extract_pack_for_app, PackTrust};
use super::version;

/// What happened to one seed archive.
#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct SeedOutcome {
  pub archive: String,
  pub pack: Option<String>,
  pub version: Option<String>,
  /// `installed`, `current` (already installed at this version or newer), `applied-before`, `too-new`, `failed`.
  pub result: String,
  pub detail: Option<String>,
}

fn seeds_file(app_data_dir: &Path) -> std::path::PathBuf {
  app_data_dir.join("packs").join(".seeds.json")
}

fn read_applied(app_data_dir: &Path) -> BTreeMap<String, String> {
  fs::read_to_string(seeds_file(app_data_dir)).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default()
}

fn write_applied(app_data_dir: &Path, applied: &BTreeMap<String, String>) {
  let _ = fs::create_dir_all(app_data_dir.join("packs"));
  if let Ok(text) = serde_json::to_string_pretty(applied) {
    let _ = fs::write(seeds_file(app_data_dir), text);
  }
}

/// Install every seed in `seed_dir` that this app should (see the module note). Never fails as a whole: each seed's
/// outcome is returned, and one bad seed does not stop the others.
pub fn apply_seeds(seed_dir: &Path, app_data_dir: &Path, trust: &PackTrust, app_version: &str) -> Vec<SeedOutcome> {
  let mut archives: Vec<_> = fs::read_dir(seed_dir)
    .map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "jmpack")).collect())
    .unwrap_or_default();
  archives.sort();
  let mut applied = read_applied(app_data_dir);
  let mut out = Vec::new();
  for path in archives {
    let archive = path.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
    let outcome = |pack: Option<&str>, ver: Option<&str>, result: &str, detail: Option<String>| SeedOutcome {
      archive: archive.clone(),
      pack: pack.map(str::to_string),
      version: ver.map(str::to_string),
      result: result.into(),
      detail,
    };
    let info = match read_archive_pack_info(&path, trust) {
      Ok(i) => i,
      Err(e) => {
        log::warn!("seed {archive}: {e}");
        out.push(outcome(None, None, "failed", Some(e)));
        continue;
      }
    };
    let seed_version = info.version.clone().unwrap_or_default();
    if !version::app_satisfies(info.requires_app.as_deref(), app_version) {
      out.push(outcome(Some(&info.id), Some(&seed_version), "too-new", info.requires_app.clone()));
      continue;
    }
    let installed = installed_pack_version(app_data_dir, &info.id);
    // Applied before and still installed: the learner's choice stands. Applied before but no longer installed (the
    // start-of-run check refused the installed copy, `refuse_untrusted_installed`): the seed goes back in.
    if applied.get(&info.id) == Some(&seed_version) && installed.is_some() {
      out.push(outcome(Some(&info.id), Some(&seed_version), "applied-before", None));
      continue;
    }
    let wanted = match installed.as_deref() {
      None => true,
      Some(have) => version::is_newer(&seed_version, have),
    };
    if !wanted {
      applied.insert(info.id.clone(), seed_version.clone());
      out.push(outcome(Some(&info.id), Some(&seed_version), "current", installed));
      continue;
    }
    match verify_and_extract_pack_for_app(&path, app_data_dir, trust, None, Some(app_version)) {
      Ok(id) => {
        log::info!("seed {archive}: installed {id} {seed_version}");
        applied.insert(id.clone(), seed_version.clone());
        out.push(outcome(Some(&id), Some(&seed_version), "installed", installed));
      }
      Err(e) => {
        log::warn!("seed {archive}: {e}");
        out.push(outcome(Some(&info.id), Some(&seed_version), "failed", Some(e)));
      }
    }
  }
  write_applied(app_data_dir, &applied);
  out
}

/// The ids of the packs this app carries as seeds: the archives in `seed_dir` that verify. An archive that does not
/// verify is never installed (`apply_seeds`), so it names no pack here either.
pub fn seed_pack_ids(seed_dir: &Path, trust: &PackTrust) -> std::collections::BTreeSet<String> {
  fs::read_dir(seed_dir)
    .map(|rd| {
      rd.flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|x| x == "jmpack"))
        .filter_map(|p| read_archive_pack_info(&p, trust).ok().map(|i| i.id))
        .collect()
    })
    .unwrap_or_default()
}

/// The packs built into this app (its seeds), read once a run: the resources do not change while it runs. A pack
/// built in cannot be removed, since the next launch would install it again (`remove.rs`).
pub fn bundled_pack_ids(app: &tauri::AppHandle) -> &'static std::collections::BTreeSet<String> {
  use tauri::Manager;
  static IDS: std::sync::OnceLock<std::collections::BTreeSet<String>> = std::sync::OnceLock::new();
  IDS.get_or_init(|| {
    let seed_dir = app.path().resource_dir().ok().map(|d| d.join("seed-packs")).filter(|d| d.is_dir());
    match (seed_dir, super::install::get_pack_trust()) {
      (Some(dir), Ok(trust)) => seed_pack_ids(&dir, &trust),
      _ => Default::default(),
    }
  })
}

/// Install the app's bundled seed packs (resources `seed-packs/`). The webview awaits it before it lists packs, so a
/// first launch finds the bundled pack installed. It is the first pack work of a run, so it first puts right whatever
/// an earlier run's install left half done (`recover_interrupted`), seeds or not. Off the main thread: a first install
/// unpacks megabytes.
#[tauri::command]
pub async fn seed_bundled_packs(app: tauri::AppHandle) -> Result<Vec<SeedOutcome>, String> {
  use tauri::Manager;
  let app_dir = app.path().app_data_dir().map_err(|e| format!("Failed resolving app data directory: {e}"))?;
  let seed_dir = app.path().resource_dir().ok().map(|d| d.join("seed-packs")).filter(|d| d.is_dir());
  // Without a trusted key (a release build with none configured) no installed pack can be checked, so the check
  // below refuses them all: fail closed, the same as an install would.
  let trust = super::install::get_pack_trust();
  if let Err(e) = &trust {
    log::warn!("packs: {e}");
  }
  let app_version = app.package_info().version.to_string();
  tauri::async_runtime::spawn_blocking(move || {
    for note in super::install::recover_interrupted(&app_dir) {
      log::info!("pack recovery: {note}");
    }
    let none = PackTrust::new(Vec::new(), Default::default()).expect("an empty trust set is valid");
    for note in super::install::refuse_untrusted_installed(&app_dir, trust.as_ref().unwrap_or(&none), Some(&app_version)) {
      log::warn!("pack check: {note}");
    }
    match (seed_dir, trust) {
      (Some(dir), Ok(trust)) => apply_seeds(&dir, &app_dir, &trust, &app_version),
      _ => Vec::new(),
    }
  })
  .await
  .map_err(|e| format!("Seeding stopped: {e}"))
}
