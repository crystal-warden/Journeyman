//! Where the learner's workspaces live: the app's data folder, or a folder the learner chose.
//!
//! The direct build keeps every pack's workspace under `app_data_dir/workspaces/<pack-id>`. The Mac
//! App Store build cannot: under the App Sandbox, an executable the app writes into its own
//! container is quarantined and will not run, so `cargo run` would build a program nobody can
//! start. Apple's exception is `com.apple.security.files.user-selected.executable`: executables
//! written into a folder the user chose in an open panel are not quarantined. So that flavor asks
//! the learner for a folder once and keeps access to it across launches with a security-scoped
//! bookmark (`com.apple.security.files.bookmarks.app-scope`).
//!
//! The workspaces go in a subfolder of the chosen one ([`CHOSEN_SUBDIR`]), never in the chosen
//! folder itself, so "Delete My Data" removes only what Journeyman created even when the learner
//! picked a folder that holds other things (their Documents folder, say).
//!
//! Everything else in the backend asks [`workspaces_root`] and does not know which case it is in.

use std::path::{Path, PathBuf};

/// The folder the workspaces occupy inside a folder the learner chose.
pub const CHOSEN_SUBDIR: &str = "journeyman-workspaces";
/// The record of the chosen folder, in app data.
pub const ROOT_RECORD: &str = "workspace-root.json";
/// The security-scoped bookmark for the chosen folder, in app data (macOS store build only).
pub const BOOKMARK_FILE: &str = "workspace-root.bookmark";

/// What `workspace_root_status` reports: where the workspaces are, and whether the learner must choose a folder first.
/// The store flavor is parked: the webview does not ask for this yet, so nothing waits on it before a run. When the
/// flavor is wired, the webview is to ask a folder for when `needs_choice` is true.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct WorkspaceRootStatus {
  /// `"app-data"` or `"user-chosen"`.
  pub source: String,
  /// The folder holding the per-pack workspaces, once there is one.
  pub path: Option<String>,
  /// This build keeps workspaces in a folder the learner chooses, and none is chosen (or the
  /// chosen one can no longer be reached). Nothing can be compiled until one is.
  pub needs_choice: bool,
}

/// The resolved location.
#[derive(Debug, Clone, PartialEq)]
pub enum WorkspacesRoot {
  AppData(PathBuf),
  UserChosen(PathBuf),
  NotChosen,
}

#[derive(serde::Serialize, serde::Deserialize)]
struct RootRecord {
  path: String,
}

pub const NOT_CHOSEN: &str =
  "Choose a folder for your workspace first: this edition of Journeyman keeps your code in a folder you pick.";

/// Resolve the workspaces root. Pure apart from `chosen_folder`, which reports the folder the
/// learner chose and the app can still reach (`None` when there is none). Off the store build the
/// answer is always the app-data folder, and `chosen_folder` is never called.
pub fn resolve_workspaces_root(
  app_data: &Path,
  user_chosen: bool,
  chosen_folder: impl FnOnce(&Path) -> Option<PathBuf>,
) -> WorkspacesRoot {
  if !user_chosen {
    return WorkspacesRoot::AppData(app_data.join("workspaces"));
  }
  match chosen_folder(app_data) {
    Some(folder) => WorkspacesRoot::UserChosen(folder.join(CHOSEN_SUBDIR)),
    None => WorkspacesRoot::NotChosen,
  }
}

impl WorkspacesRoot {
  pub fn status(&self) -> WorkspaceRootStatus {
    let (source, path) = match self {
      WorkspacesRoot::AppData(p) => ("app-data", Some(p)),
      WorkspacesRoot::UserChosen(p) => ("user-chosen", Some(p)),
      WorkspacesRoot::NotChosen => ("user-chosen", None),
    };
    WorkspaceRootStatus {
      source: source.into(),
      path: path.map(|p| p.to_string_lossy().into_owned()),
      needs_choice: matches!(self, WorkspacesRoot::NotChosen),
    }
  }
}

/// Record a chosen folder (and its bookmark, when the platform made one) in app data.
pub fn record_chosen_folder(app_data: &Path, folder: &Path, bookmark: Option<&[u8]>) -> Result<(), String> {
  if !folder.is_absolute() || !folder.is_dir() {
    return Err(format!("not a folder: {}", folder.display()));
  }
  std::fs::create_dir_all(app_data).map_err(|e| e.to_string())?;
  let record = RootRecord { path: folder.to_string_lossy().into_owned() };
  let json = serde_json::to_string_pretty(&record).map_err(|e| e.to_string())?;
  std::fs::write(app_data.join(ROOT_RECORD), json).map_err(|e| e.to_string())?;
  match bookmark {
    Some(data) => std::fs::write(app_data.join(BOOKMARK_FILE), data).map_err(|e| e.to_string())?,
    None => {
      let _ = std::fs::remove_file(app_data.join(BOOKMARK_FILE));
    }
  }
  Ok(())
}

/// The folder last recorded by [`record_chosen_folder`], if any.
pub fn recorded_folder(app_data: &Path) -> Option<PathBuf> {
  let raw = std::fs::read_to_string(app_data.join(ROOT_RECORD)).ok()?;
  let record: RootRecord = serde_json::from_str(&raw).ok()?;
  Some(PathBuf::from(record.path))
}

/// The chosen folder, if the app can still reach it. On the macOS store build this is where the
/// bookmark is resolved and access to it started; elsewhere the recorded path is enough.
fn chosen_folder(app_data: &Path) -> Option<PathBuf> {
  let recorded = recorded_folder(app_data)?;
  #[cfg(all(feature = "app-store", target_os = "macos"))]
  let reachable = bookmark::resolve(std::fs::read(app_data.join(BOOKMARK_FILE)).ok().as_deref(), &recorded);
  #[cfg(not(all(feature = "app-store", target_os = "macos")))]
  let reachable = Some(recorded).filter(|p| p.is_dir());
  reachable
}

/// The folder holding every pack's workspace, for this build.
pub(crate) fn workspaces_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
  match resolve_workspaces_root(&super::app_data_base(app), crate::flavor::APP_SANDBOXED, chosen_folder) {
    WorkspacesRoot::AppData(p) | WorkspacesRoot::UserChosen(p) => Ok(p),
    WorkspacesRoot::NotChosen => Err(NOT_CHOSEN.into()),
  }
}

/// Where the workspaces live, and whether the learner still has to choose. Every build answers;
/// the direct build always says `app-data`.
#[tauri::command]
pub fn workspace_root_status(app: tauri::AppHandle) -> WorkspaceRootStatus {
  resolve_workspaces_root(&super::app_data_base(&app), crate::flavor::APP_SANDBOXED, chosen_folder).status()
}

/// Ask the learner for the workspace folder (an open panel run by the backend, so the folder that
/// gets the sandbox's access is one the learner really picked, never a path the webview supplied),
/// then keep it with a security-scoped bookmark. Store build only.
#[cfg(feature = "app-store")]
#[tauri::command]
pub fn choose_workspace_root(app: tauri::AppHandle) -> Result<WorkspaceRootStatus, String> {
  let folder = pick_folder(&app)?;
  #[cfg(target_os = "macos")]
  let bookmark = Some(bookmark::create(&folder)?);
  #[cfg(not(target_os = "macos"))]
  let bookmark: Option<Vec<u8>> = None;
  let app_data = super::app_data_base(&app);
  record_chosen_folder(&app_data, &folder, bookmark.as_deref())?;
  Ok(workspace_root_status(app))
}

/// TODO(workspace picker): show the open panel. `tauri-plugin-dialog` is already a dependency (Cargo.toml) and registered
/// (`.plugin(tauri_plugin_dialog::init())` in `lib.rs::run`); no webview permission is needed because the backend calls
/// it. What is left is the call, and making `choose_workspace_root` an async command (below):
///
/// ```ignore
/// use tauri_plugin_dialog::DialogExt;
/// let picked = app.dialog().file()
///   .set_title("Choose a folder for your Journeyman workspace")
///   .blocking_pick_folder();          // NSOpenPanel with canChooseDirectories on macOS
/// picked.and_then(|p| p.into_path().ok()).ok_or("no folder chosen")
/// ```
///
/// The panel must run on the main thread on macOS, and Tauri runs a plain (non-async) command ON the main thread, so
/// `blocking_pick_folder` must be called from an async command (`#[tauri::command(async)]`): from a plain one it
/// waits on the thread that has to show the panel. The plugin dispatches the panel to the main thread itself.
#[cfg(feature = "app-store")]
fn pick_folder(app: &tauri::AppHandle) -> Result<PathBuf, String> {
  let _ = app;
  Err("The folder picker is not wired up in this build yet (see workspace/root.rs).".into())
}

/// Security-scoped bookmarks for the chosen folder (macOS store build).
///
/// TODO(bookmarks): implement with `objc2-foundation` (a macOS-only dependency, features
/// `NSURL`, `NSData`, `NSError`, `NSString`):
///   * create: `NSURL::fileURLWithPath(&NSString::from_str(path))`, then
///     `url.bookmarkDataWithOptions_includingResourceValuesForKeys_relativeToURL_error(
///       NSURLBookmarkCreationOptions::WithSecurityScope, None, None)` and keep the bytes;
///   * resolve: `NSURL::URLByResolvingBookmarkData_options_relativeToURL_bookmarkDataIsStale_error(
///       &NSData::with_bytes(bytes), NSURLBookmarkResolutionOptions::WithSecurityScope, None, &mut stale)`,
///     then `url.startAccessingSecurityScopedResource()` ONCE per launch (cache the result in a
///     `OnceLock`; balance it with `stopAccessingSecurityScopedResource` on exit). When `stale` comes
///     back true, create a fresh bookmark from the resolved URL and rewrite `BOOKMARK_FILE`.
///
/// Until then the stub below keeps the recorded path, which works only for the launch in which the
/// folder was chosen: after a relaunch the sandbox no longer grants access to it, the workspace's
/// writes fail, and the learner has to choose the folder again.
#[cfg(all(feature = "app-store", target_os = "macos"))]
mod bookmark {
  use std::path::{Path, PathBuf};

  pub fn create(folder: &Path) -> Result<Vec<u8>, String> {
    let _ = folder;
    Ok(Vec::new())
  }

  pub fn resolve(data: Option<&[u8]>, recorded: &Path) -> Option<PathBuf> {
    let _ = data;
    Some(recorded.to_path_buf()).filter(|p| p.is_dir())
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_direct_build_keeps_workspaces_in_app_data_and_never_asks() {
    let root = resolve_workspaces_root(Path::new("/data"), false, |_| panic!("not consulted"));
    assert_eq!(root, WorkspacesRoot::AppData(PathBuf::from("/data/workspaces")));
    assert!(!root.status().needs_choice);
    assert_eq!(root.status().source, "app-data");
  }

  #[test]
  fn the_store_build_asks_until_a_folder_is_chosen_then_uses_a_subfolder_of_it() {
    let unchosen = resolve_workspaces_root(Path::new("/data"), true, |_| None);
    assert_eq!(unchosen, WorkspacesRoot::NotChosen);
    assert!(unchosen.status().needs_choice);
    assert_eq!(unchosen.status().path, None);

    let chosen = resolve_workspaces_root(Path::new("/data"), true, |_| Some(PathBuf::from("/Users/learner/Code")));
    // Never the chosen folder itself, so erasing workspaces cannot touch what else is in it.
    assert_eq!(chosen, WorkspacesRoot::UserChosen(PathBuf::from("/Users/learner/Code").join(CHOSEN_SUBDIR)));
    assert!(!chosen.status().needs_choice);
  }

  #[test]
  fn a_recorded_folder_round_trips_and_a_bogus_one_is_refused() {
    let data = tempfile::tempdir().unwrap();
    let chosen = tempfile::tempdir().unwrap();
    assert_eq!(recorded_folder(data.path()), None);
    record_chosen_folder(data.path(), chosen.path(), Some(b"bookmark")).unwrap();
    assert_eq!(recorded_folder(data.path()).as_deref(), Some(chosen.path()));
    assert_eq!(std::fs::read(data.path().join(BOOKMARK_FILE)).unwrap(), b"bookmark");
    // Re-choosing without a bookmark drops the stale one rather than pairing it with a new path.
    record_chosen_folder(data.path(), chosen.path(), None).unwrap();
    assert!(!data.path().join(BOOKMARK_FILE).exists());
    assert!(record_chosen_folder(data.path(), Path::new("relative/path"), None).is_err());
    assert!(record_chosen_folder(data.path(), &chosen.path().join("missing"), None).is_err());
  }
}
