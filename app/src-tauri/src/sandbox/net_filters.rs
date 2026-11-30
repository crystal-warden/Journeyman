//! The Windows cage's network filters, as the app sees them: whether they are in place, the one-time notice when
//! they are not, and the elevated step that adds them (wincage/src/wfp.rs says what they are and why they need an
//! administrator).
//!
//! Without them the cage still runs learner code, because the AppContainer and the firewall's policy already drop
//! the traffic (measured 2026-11-06); the learner is told once per install, in plain words, and Settings can add
//! them later through the same UAC prompt the installer uses. Everything here asks `wincage.exe`, so the policy lives
//! in one place; off Windows there is no cage and every answer is "not_applicable".
//!
//! **Not offered in this release** (`NETWORK_FILTERS_OFFERED`): the first set, once installed, refused every caged
//! TCP connect, loopback included. Until a fixed set is verified on a Windows machine with the filters in place, the
//! app neither shows the notice nor the Settings row nor installs them, and the installer's hook is not wired
//! (windows/hooks.nsh). The cage itself is unchanged: it runs without them and logs the gap.

use std::path::{Path, PathBuf};
use std::process::Command;

use super::sandbox::find_wincage;

/// Whether the app tells the learner about the filters and offers to install them. Off until a fixed set is verified
/// on a Windows machine with the filters in place; turn it on together with the installer hook (windows/hooks.nsh).
pub const NETWORK_FILTERS_OFFERED: bool = false;

/// Beside `wincage.exe`, so an uninstall removes it and a reinstall asks again; an update keeps it.
const MARKER: &str = "network-filters-notice-shown";

/// What `wincage --check-filters` exit code means: 0 in place, 1 not installed, anything else could not be read.
pub fn status_from_exit(code: Option<i32>) -> &'static str {
    match code {
        Some(0) => "in_place",
        Some(1) => "missing",
        _ => "unknown",
    }
}

/// Whether the notice is still owed: the filters are not known to be in place and this install has not shown it.
pub fn notice_pending(status: &str, markers: &[PathBuf]) -> bool {
    (status == "missing" || status == "unknown") && !markers.iter().any(|m| m.exists())
}

fn marker_paths(cage: &Path) -> Vec<PathBuf> {
    let mut v = vec![cage.with_file_name(MARKER)];
    // The install folder may not be writable (a machine-wide install): fall back to the per-user folder.
    if let Some(d) = std::env::var_os("LOCALAPPDATA") {
        v.push(PathBuf::from(d).join("Journeyman").join(MARKER));
    }
    v
}

/// `wincage <flag>` with no console window flashing over the app.
fn cage_command(cage: &Path, flag: &str) -> Command {
    let mut cmd = Command::new(cage);
    cmd.arg(flag);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    cmd
}

fn check(cage: &Path) -> &'static str {
    match cage_command(cage, "--check-filters").output() {
        Ok(o) => status_from_exit(o.status.code()),
        Err(_) => "unknown",
    }
}

/// "in_place", "missing", "unknown", "not_offered" while the filters are not offered (`NETWORK_FILTERS_OFFERED`), or
/// "not_applicable" when there is no cage (every other OS).
#[tauri::command]
pub fn network_filters_status() -> String {
    match find_wincage() {
        Some(_) if !NETWORK_FILTERS_OFFERED => "not_offered".to_string(),
        Some(cage) => check(&cage).to_string(),
        None => "not_applicable".to_string(),
    }
}

/// The status when the learner is owed the one-time notice, else None (always None while the filters are not offered).
#[tauri::command]
pub fn network_filters_notice() -> Option<String> {
    if !NETWORK_FILTERS_OFFERED {
        return None;
    }
    let cage = find_wincage()?;
    let status = check(&cage);
    notice_pending(status, &marker_paths(&cage)).then(|| status.to_string())
}

/// The learner has seen the notice, whatever they answered: not shown again for this install.
#[tauri::command]
pub fn network_filters_notice_answered() {
    let Some(cage) = find_wincage() else { return };
    for m in marker_paths(&cage) {
        if let Some(dir) = m.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        if std::fs::write(&m, b"shown").is_ok() {
            return;
        }
    }
}

/// Add the filters through a UAC prompt (`wincage --request-install-filters`). Err carries the reason in plain
/// words (declined, failed); Ok is the confirmation. Blocks until the prompt is answered, so it runs off the UI thread.
#[tauri::command]
pub async fn install_network_filters() -> Result<String, String> {
    if !NETWORK_FILTERS_OFFERED {
        return Err("the network filters are not offered in this release".to_string());
    }
    let cage = find_wincage().ok_or("this computer has no Windows cage to add filters for")?;
    tauri::async_runtime::spawn_blocking(move || {
        let out = cage_command(&cage, "--request-install-filters")
            .output()
            .map_err(|e| format!("could not start the cage: {e}"))?;
        if out.status.success() {
            Ok("The network filters are installed.".to_string())
        } else {
            let said = String::from_utf8_lossy(&out.stderr);
            let said = said.trim().trim_start_matches("wincage: ");
            Err(if said.is_empty() { "the network filters were not installed".to_string() } else { said.to_string() })
        }
    })
    .await
    .map_err(|e| format!("the install did not finish: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exit_codes_map_to_states() {
        assert_eq!(status_from_exit(Some(0)), "in_place");
        assert_eq!(status_from_exit(Some(1)), "missing");
        assert_eq!(status_from_exit(Some(2)), "unknown");
        assert_eq!(status_from_exit(Some(121)), "unknown");
        assert_eq!(status_from_exit(None), "unknown");
    }

    #[test]
    fn the_notice_is_owed_once_and_only_when_the_filters_are_not_known_to_be_in_place() {
        let dir = std::env::temp_dir().join(format!("jm-netfilters-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let marker = dir.join(MARKER);
        let _ = std::fs::remove_file(&marker);
        let markers = [marker.clone()];
        assert!(notice_pending("missing", &markers));
        assert!(notice_pending("unknown", &markers));
        assert!(!notice_pending("in_place", &markers));
        assert!(!notice_pending("not_applicable", &markers));
        std::fs::write(&marker, b"shown").unwrap();
        assert!(!notice_pending("missing", &markers), "shown once per install");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn while_the_filters_are_not_offered_nothing_is_owed_and_nothing_installs() {
        if !NETWORK_FILTERS_OFFERED {
            assert_eq!(network_filters_notice(), None);
            if cfg!(windows) && find_wincage().is_some() {
                assert_eq!(network_filters_status(), "not_offered");
            }
            let r = tauri::async_runtime::block_on(install_network_filters());
            assert!(r.unwrap_err().contains("not offered"));
        }
    }

    #[test]
    fn there_is_no_cage_off_windows() {
        if !cfg!(windows) {
            assert_eq!(network_filters_status(), "not_applicable");
            assert_eq!(network_filters_notice(), None);
        }
    }
}
