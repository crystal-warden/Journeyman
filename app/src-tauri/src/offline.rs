//! Work offline: one switch, off by default, that refuses every network request the app itself makes. The learner
//! sees it the other way round, as the "Network connection" checkbox in Settings > Data and "Network Connection" in
//! the Options menu, checked while Work offline is off.
//!
//! Each place that would go online asks [`refuse_if_offline`] at the point the request is made, so a hidden button is
//! never the only guard: the app update check and install (updater.rs), the pack update check and download
//! (pack/update.rs), the mentor model download (mentor/model.rs), the toolchain download (toolchain/fetch.rs), the
//! paid-pack licence check (pack/licensing.rs) and Apple's Command Line Tools installer (toolchain/mac_readiness.rs),
//! which downloads from Apple. Traffic that never leaves the computer is not refused: the mentor's model server and the
//! Browser tab's pages are on loopback. The learner's own programs are not this switch's business either: the sandbox
//! keeps them to loopback whether it is on or off.
//!
//! The choice is kept in `<app data>/network.json`, not in the webview's localStorage with the display preferences:
//! the refusal is made here, and it must hold from the start, before the window has loaded anything.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

/// What a refused request was for, so the learner reads which action the switch stopped.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Purpose {
  Download,
  Check,
  Activate,
}

/// The opening every refusal shares; the webview recognises a refusal by it (src/features/app/workOffline.ts).
pub const OFFLINE_PREFIX: &str = "Network connection is turned off.";

/// The reason a refused request fails with, in the learner's words.
pub fn refusal(purpose: Purpose) -> String {
  let to = match purpose {
    Purpose::Download => "download this",
    Purpose::Check => "check for updates",
    Purpose::Activate => "activate this pack online",
  };
  format!("{OFFLINE_PREFIX} Turn on Network connection in Settings to {to}.")
}

static WORK_OFFLINE: AtomicBool = AtomicBool::new(false);

// The suite runs its tests side by side in one process, and some of them reach the network on purpose (the model
// download tests), so a test's switch is its own thread's, never the process's.
#[cfg(test)]
thread_local! {
  static TEST_WORK_OFFLINE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[cfg(not(test))]
pub fn is_offline() -> bool {
  WORK_OFFLINE.load(Ordering::Acquire)
}

#[cfg(test)]
pub fn is_offline() -> bool {
  TEST_WORK_OFFLINE.with(|c| c.get())
}

fn set_offline(on: bool) {
  WORK_OFFLINE.store(on, Ordering::Release);
  #[cfg(test)]
  TEST_WORK_OFFLINE.with(|c| c.set(on));
}

/// `Err` with the plain reason when the learner chose to work offline; every outbound request starts with this.
pub fn refuse_if_offline(purpose: Purpose) -> Result<(), String> {
  if is_offline() {
    log::info!("work offline: refused a request ({purpose:?})");
    return Err(refusal(purpose));
  }
  Ok(())
}

const FILE: &str = "network.json";

#[derive(serde::Serialize, serde::Deserialize, Default)]
struct Stored {
  #[serde(default)]
  work_offline: bool,
}

/// The stored choice; off when there is none or it cannot be read.
fn load(app_data_dir: &Path) -> bool {
  std::fs::read_to_string(app_data_dir.join(FILE))
    .ok()
    .and_then(|s| serde_json::from_str::<Stored>(&s).ok())
    .is_some_and(|s| s.work_offline)
}

fn save(app_data_dir: &Path, on: bool) -> Result<(), String> {
  std::fs::create_dir_all(app_data_dir).map_err(|e| format!("Could not save the setting: {e}"))?;
  let text = serde_json::to_string(&Stored { work_offline: on }).map_err(|e| e.to_string())?;
  std::fs::write(app_data_dir.join(FILE), text).map_err(|e| format!("Could not save the setting: {e}"))
}

/// Read the stored choice. Called first thing in setup, before anything could ask to go online.
pub fn init(app_data_dir: &Path) {
  set_offline(load(app_data_dir));
}

/// Delete My Data removes the settings, this one with them: the switch is off again, and nothing goes online until
/// the learner asks.
pub fn reset(app_data_dir: &Path) {
  let _ = std::fs::remove_file(app_data_dir.join(FILE));
  set_offline(false);
}

#[tauri::command]
pub fn get_work_offline() -> bool {
  is_offline()
}

/// Turn the switch on or off and keep the choice. The switch takes effect at once, even if it could not be saved.
#[tauri::command]
pub fn set_work_offline(app: tauri::AppHandle, on: bool) -> Result<bool, String> {
  set_offline(on);
  save(&crate::workspace::app_data_base(&app), on)?;
  Ok(on)
}

// The updater's own test (updater.rs, `--features updater`) and the IPC tests (ipc_security_tests.rs) turn the switch on
// the same way.
#[cfg(test)]
pub(crate) use tests::OfflineForThisTest;

#[cfg(test)]
mod tests {
  use super::*;

  /// Turn the switch on for this test's thread, and off again however the test ends.
  pub(crate) struct OfflineForThisTest;

  impl OfflineForThisTest {
    pub(crate) fn on() -> Self {
      set_offline(true);
      OfflineForThisTest
    }
  }

  impl Drop for OfflineForThisTest {
    fn drop(&mut self) {
      set_offline(false);
    }
  }

  #[test]
  fn the_switch_is_off_until_chosen_and_the_choice_is_kept() {
    let t = tempfile::TempDir::new().unwrap();
    assert!(!load(t.path()), "off by default");
    save(t.path(), true).unwrap();
    assert!(load(t.path()));
    init(t.path());
    assert!(is_offline());
    reset(t.path());
    assert!(!is_offline() && !load(t.path()), "Delete My Data turns it off and removes the file");
    std::fs::write(t.path().join(FILE), "not json").unwrap();
    assert!(!load(t.path()), "an unreadable file is the default, off");
  }

  #[test]
  fn a_refusal_says_why_in_plain_words() {
    let _offline = OfflineForThisTest::on();
    assert_eq!(
      refuse_if_offline(Purpose::Download).unwrap_err(),
      "Network connection is turned off. Turn on Network connection in Settings to download this."
    );
    assert!(refuse_if_offline(Purpose::Check).unwrap_err().ends_with("to check for updates."));
    assert!(refuse_if_offline(Purpose::Activate).unwrap_err().starts_with(OFFLINE_PREFIX));
    drop(_offline);
    assert!(refuse_if_offline(Purpose::Download).is_ok());
  }

  /// Every guarded path refuses before it builds a client: each one is pointed at an address that would fail
  /// differently (or succeed) if a request were sent, and must answer the offline reason instead.
  #[test]
  fn every_guarded_path_refuses_while_offline() {
    let t = tempfile::TempDir::new().unwrap();
    let _offline = OfflineForThisTest::on();
    let refused = |r: Result<(), String>, what: &str| {
      let err = r.expect_err(what);
      assert!(err.starts_with(OFFLINE_PREFIX), "{what}: {err}");
    };

    // The pack update check and download: a pack with an update address.
    let pack = t.path().join("packs").join("py");
    std::fs::create_dir_all(&pack).unwrap();
    std::fs::write(pack.join("manifest.json"), r#"{"id":"py","version":"1.0.0","updates":{"url":"https://127.0.0.1:9/latest.json"}}"#).unwrap();
    refused(crate::pack::update::check_in(t.path(), "py", "1.0.0").map(|_| ()), "pack update check");
    let trust = crate::pack::install::PackTrust::single([7u8; 32]);
    refused(crate::pack::update::update_in(t.path(), "py", &trust, "1.0.0").map(|_| ()), "pack update download");

    // The paid-pack licence check (only in a build with the paid-packs feature, and never in the store build).
    #[cfg(all(feature = "paid-packs", not(feature = "app-store")))]
    refused(crate::pack::licensing::verify_license_online("python", "KEY").map(|_| ()), "licence check");

    // The toolchain download.
    refused(crate::toolchain::download_and_extract_toolchain("py", "1.97.0", "x86_64-unknown-linux-gnu", t.path()).map(|_| ()), "toolchain download");
    assert!(!t.path().join("toolchains").exists(), "nothing is prepared for a refused download");

    // The mentor model download (the streaming download every model goes through).
    let cancel = AtomicBool::new(false);
    let res = tauri::async_runtime::block_on(crate::mentor::download_file_stream(
      "https://huggingface.co/robots.txt",
      &t.path().join("m.part"),
      &t.path().join("m.gguf"),
      None,
      &cancel,
      |_, _, _| {},
    ));
    refused(res, "model download");

    // Apple's Command Line Tools installer, which downloads from Apple.
    #[cfg(not(feature = "app-store"))]
    refused(crate::toolchain::mac_readiness::install_mac_clt(), "Command Line Tools installer");
  }
}
