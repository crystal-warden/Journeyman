//! Removing an installed pack (Library > Remove…).
//!
//! Removal deletes the pack's three folders in app data and nothing else: the pack itself (`packs/<id>`), the version
//! kept for going back (`packs/.previous/<id>`), and its toolchain folder (`toolchains/<id>`, which holds the vendored
//! sources, the sources kept for going back and the placed toolchain). The learner's Practice Record (`ledger/`), their
//! record documents (`records/`) and their activations (`activations/`) stay, so reinstalling a pack they bought finds
//! it unlocked. With `delete_work`, the pack's workspace goes too; its progress records are the webview's to clear.
//!
//! Only a pack installed in app data can be removed. A pack placed for development is served from the webview's own
//! `/packs/` and is not in app data, so it is refused as not installed. A pack built into the app (a bundled seed,
//! `seed.rs`) is refused too: the next launch would install it again.
//!
//! Links are never followed. A link inside a pack's folder is deleted, never what it points at, and a folder that is
//! itself a link leading outside app data (or outside the workspaces folder) is refused before anything is deleted.

use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::install::{staging_name, update_pack_index, INSTALL_LOCK};

/// What removing a pack would free, measured without following links.
#[derive(Debug, Clone, serde::Serialize, PartialEq)]
pub struct PackSize {
    /// The pack, its kept earlier version and its toolchain folder.
    pub bytes: u64,
    /// The learner's workspace for the pack, which only "Also delete my work" removes.
    pub work_bytes: u64,
    /// Built into the app (a bundled seed): not removable.
    pub bundled: bool,
    /// Installed in app data, the only place a pack can be removed from.
    pub installed: bool,
}

/// The three folders removing a pack deletes, in the order it deletes them.
pub fn pack_paths(app_data_dir: &Path, pack_id: &str) -> [PathBuf; 3] {
    let packs = app_data_dir.join("packs");
    [packs.join(pack_id), packs.join(".previous").join(pack_id), app_data_dir.join("toolchains").join(pack_id)]
}

/// The bytes under `path`, without following links (a link counts as nothing). Zero when it is absent.
pub fn tree_bytes(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else { return 0 };
    if meta.is_dir() {
        fs::read_dir(path).map(|rd| rd.flatten().map(|e| tree_bytes(&e.path())).sum()).unwrap_or(0)
    } else if meta.is_file() {
        meta.len()
    } else {
        0
    }
}

/// Refuse a path that resolves outside `root`: one whose parent folder is reached through a link leading out, or that
/// is itself a link leading out. An absent path, or a link to nothing, has nothing outside to reach.
fn check_within(root: &Path, path: &Path) -> Result<(), String> {
    let Ok(meta) = fs::symlink_metadata(path) else { return Ok(()) };
    let outside = || format!("{} leads outside Journeyman's data folder, so nothing was removed.", path.display());
    let root = fs::canonicalize(root).map_err(|e| format!("Could not read {}: {e}", root.display()))?;
    let parent = path.parent().ok_or_else(outside)?;
    if !fs::canonicalize(parent).map_err(|e| format!("Could not read {}: {e}", parent.display()))?.starts_with(&root) {
        return Err(outside());
    }
    if meta.file_type().is_symlink() {
        if let Ok(target) = fs::canonicalize(path) {
            if !target.starts_with(&root) {
                return Err(outside());
            }
        }
    }
    Ok(())
}

/// Delete a path without following links: a link is removed itself (a file link, or a directory link on Windows), a
/// folder with everything under it (`remove_dir_all` removes the links inside it, not their targets).
fn remove_path(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
        Ok(m) if m.file_type().is_symlink() => fs::remove_file(path).or_else(|_| fs::remove_dir(path)),
        Ok(m) if m.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
    }
}

/// Whether a pack is installed in app data (its folder is there, as a folder or a link).
pub fn installed_in_app_data(app_data_dir: &Path, pack_id: &str) -> bool {
    crate::workspace::valid_pack_id(pack_id) && fs::symlink_metadata(app_data_dir.join("packs").join(pack_id)).is_ok()
}

/// What [`remove_pack_in`] would free for this pack, and whether it may be removed at all.
pub fn pack_size_in(
    app_data_dir: &Path,
    workspaces_root: Option<&Path>,
    pack_id: &str,
    bundled: &BTreeSet<String>,
) -> Result<PackSize, String> {
    if !crate::workspace::valid_pack_id(pack_id) {
        return Err(format!("Invalid pack ID: {pack_id:?}"));
    }
    Ok(PackSize {
        bytes: pack_paths(app_data_dir, pack_id).iter().map(|p| tree_bytes(p)).sum(),
        work_bytes: workspaces_root
            .map(|root| tree_bytes(&crate::workspace::pack_workspace_path(root, Some(pack_id))))
            .unwrap_or(0),
        bundled: bundled.contains(pack_id),
        installed: installed_in_app_data(app_data_dir, pack_id),
    })
}

/// Remove an installed pack (see the module note), under the install lock. With `delete_work`, the pack's workspace
/// under `workspaces_root` goes too (`None`: the store build's folder is not chosen yet, so there is none). Returns the
/// bytes freed, measured before anything is deleted. Every refusal comes before the first deletion.
pub fn remove_pack_in(
    app_data_dir: &Path,
    workspaces_root: Option<&Path>,
    pack_id: &str,
    delete_work: bool,
    bundled: &BTreeSet<String>,
) -> Result<u64, String> {
    if !crate::workspace::valid_pack_id(pack_id) {
        return Err(format!("Invalid pack ID: {pack_id:?}"));
    }
    if bundled.contains(pack_id) {
        return Err(format!("{pack_id} is built into the app, so it cannot be removed. It would come back the next time Journeyman starts."));
    }
    let _lock = INSTALL_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    if !installed_in_app_data(app_data_dir, pack_id) {
        return Err(format!(
            "{pack_id} is not installed in Journeyman's data folder, so there is nothing to remove. A pack placed for development is removed from the app's packs folder instead."
        ));
    }
    let [pack, previous, toolchain] = pack_paths(app_data_dir, pack_id);
    let mut targets = vec![(pack.clone(), app_data_dir.to_path_buf()), (previous, app_data_dir.to_path_buf()), (toolchain, app_data_dir.to_path_buf())];
    if delete_work {
        if let Some(root) = workspaces_root {
            targets.push((crate::workspace::pack_workspace_path(root, Some(pack_id)), root.to_path_buf()));
        }
    }
    for (path, root) in &targets {
        check_within(root, path)?;
    }
    let freed = targets.iter().map(|(p, _)| tree_bytes(p)).sum();

    // Out of the index first: the pack's folder and its kept version are set aside together under a name the index
    // skips, so a removal cut short never leaves half a pack listed, nor a kept version the next launch would put back
    // as the pack (`recover_interrupted` restores a lone kept version, and deletes what is set aside here).
    let packs = app_data_dir.join("packs");
    let aside = packs.join(format!(".{}", staging_name("removing")));
    fs::create_dir(&aside).map_err(|e| format!("Could not remove {pack_id}: {e}"))?;
    if let Err(e) = fs::rename(&pack, aside.join("pack")) {
        let _ = fs::remove_dir(&aside);
        return Err(format!("Could not remove {pack_id}: {e}"));
    }
    if fs::symlink_metadata(&targets[1].0).is_ok() {
        if let Err(e) = fs::rename(&targets[1].0, aside.join("previous")) {
            let _ = fs::rename(aside.join("pack"), &pack);
            let _ = fs::remove_dir(&aside);
            return Err(format!("Could not remove {pack_id}: {e}"));
        }
    }
    let indexed = update_pack_index(&packs);
    targets[0].0 = aside;
    let failed: Vec<String> = targets
        .iter()
        .filter_map(|(path, _)| remove_path(path).err().map(|e| format!("{}: {e}", path.display())))
        .collect();
    indexed?;
    if !failed.is_empty() {
        return Err(format!("{pack_id} is no longer installed, but some of its files could not be deleted: {}", failed.join("; ")));
    }
    Ok(freed)
}

fn workspaces_root(app: &tauri::AppHandle) -> Option<PathBuf> {
    crate::workspace::root::workspaces_root(app).ok()
}

/// The size the Remove dialog names, and whether the pack is built into the app (its card says so instead of offering
/// Remove).
#[tauri::command(async)]
pub fn pack_size(app: tauri::AppHandle, pack_id: String) -> Result<PackSize, String> {
    let app_dir = crate::workspace::app_data_base(&app);
    pack_size_in(&app_dir, workspaces_root(&app).as_deref(), &pack_id, super::seed::bundled_pack_ids(&app))
}

/// Remove an installed pack, and with `delete_work` the learner's workspace for it. The webview closes the pack first
/// when it is the open one; the backend stops routing workspace commands to it either way.
#[tauri::command(async)]
pub fn remove_pack(app: tauri::AppHandle, pack_id: String, delete_work: bool) -> Result<u64, String> {
    let app_dir = crate::workspace::app_data_base(&app);
    let removed = remove_pack_in(&app_dir, workspaces_root(&app).as_deref(), &pack_id, delete_work, super::seed::bundled_pack_ids(&app));
    // Gone, even when some files stayed behind: workspace commands go to no pack rather than recreate its folder.
    if !installed_in_app_data(&app_dir, &pack_id) {
        let mut active = crate::platform::ACTIVE_PACK.lock().unwrap_or_else(|e| e.into_inner());
        if active.as_deref() == Some(pack_id.as_str()) {
            *active = None;
        }
    }
    let freed = removed?;
    log::info!("packs: removed {pack_id} ({freed} bytes{})", if delete_work { ", with its workspace" } else { "" });
    Ok(freed)
}
