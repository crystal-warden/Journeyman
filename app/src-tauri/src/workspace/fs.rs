use tauri::Manager;
use crate::platform::ACTIVE_PACK;

/// The directory name used before any pack is active (pack discovery, or a pack-less shell).
pub const NO_PACK_WORKSPACE: &str = "_shell";

/// Paths the app's own plumbing owns — never listed, never editable from the webview.
pub const WORKSPACE_INTERNAL: [&str; 4] = ["target", ".cargo", ".journeyman", "Cargo.lock"];

/// A pack id is used as a directory name, so it must be a plain, bounded identifier — never a path. The one rule,
/// held in five places (here, `validPackId` in content/packLoader.ts and scripts/validate_pack.mjs, `valid_pack_id` in
/// scripts/gen-pack-index.py and scripts/pack-id.sh) and checked by one table (scripts/pack_id_cases.json):
/// `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`, and never `.` or `..`. Starting with a letter or digit keeps out hidden names
/// (`.staging`), the app's own (`_shell`) and anything a shell would read as a flag (`-rf`).
pub(crate) fn valid_pack_id(id: &str) -> bool {
  let mut chars = id.chars();
  matches!(chars.next(), Some(c) if c.is_ascii_alphanumeric())
    && id.len() <= 64
    && id != "."
    && id != ".."
    && chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

pub(crate) fn app_data_base(app: &tauri::AppHandle) -> std::path::PathBuf {
  app
    .path()
    .app_data_dir()
    .unwrap_or_else(|_| std::env::current_dir().unwrap_or_default())
}

/// `app_data_dir/workspaces/<pack-id>` (or `_shell` with no active pack). Pure, for tests.
pub(crate) fn pack_workspace_path(root: &std::path::Path, pack: Option<&str>) -> std::path::PathBuf {
  root.join(pack.unwrap_or(NO_PACK_WORKSPACE))
}

pub(crate) fn get_workspace_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
  let pack = ACTIVE_PACK.lock().unwrap_or_else(|e| e.into_inner()).clone();
  // `app_data_dir/workspaces`, or the folder the learner chose in the store build (`root.rs`).
  let ws_dir = pack_workspace_path(&super::root::workspaces_root(app)?, pack.as_deref());
  if !ws_dir.exists() {
    std::fs::create_dir_all(&ws_dir).map_err(|e| e.to_string())?;
  }
  Ok(ws_dir)
}

/// The folder that keeps what Delete My Data leaves (installed packs, their toolchains, the mentor model), so the
/// dialog can name it exactly: removing the app does not always remove it.
#[tauri::command]
pub(crate) fn app_data_folder(app: tauri::AppHandle) -> String {
  app_data_base(&app).display().to_string()
}

/// Purge the learner's workspaces on disk. Part of "Delete My Data": localStorage.clear() covers
/// browser state, this covers the code they actually wrote. Workspaces are per pack, so this removes
/// EVERY pack's directory (`app_data_dir/workspaces`), the pre-split shared `workspace` dir and the
/// practice ledger with its signing keys, the device key and the witness key (`app_data_dir/ledger`), the record documents (`app_data_dir/records`),
/// the crash reports (`app_data_dir/crash-reports`, crash.rs), the Work offline setting (offline.rs), the mentor model
/// choices, the first-run records and readiness profiles (see `remove_learner_data`) and the app's log,
/// then recreates the active pack's empty workspace. The pack activations (`app_data_dir/activations`) stay, as do the
/// downloaded components (the mentor model, toolchains, installed packs): they hold nothing of the learner's.
#[tauri::command]
pub(crate) fn clear_workspace_data(app: tauri::AppHandle) -> Result<(), String> {
  let base = app_data_base(&app);
  // The workspaces root is `base/workspaces`, or in the store build Journeyman's own subfolder of the
  // folder the learner chose (never the chosen folder itself). Not chosen yet: nothing there to remove.
  let workspaces = super::root::workspaces_root(&app).unwrap_or_else(|_| base.join("workspaces"));
  // The practice ledger is the learner's record of their work, so it goes too: erasure is total. So do the record
  // documents, the crash reports and the Work offline choice.
  remove_learner_data(&base, workspaces)?;
  // Pack activations (`activations/`) are kept: they are proof of purchase, not learning data, so a learner who wipes
  // their data keeps what they paid for.
  // The app's log goes too: it can hold file paths, and so the learner's user name. The current file is open for
  // writing, so each file is removed, or emptied where the platform will not remove an open file (Windows).
  if let Ok(logs) = app.path().app_log_dir() {
    for entry in std::fs::read_dir(&logs).into_iter().flatten().flatten() {
      let path = entry.path();
      if path.is_file() && std::fs::remove_file(&path).is_err() {
        let _ = std::fs::write(&path, b"");
      }
    }
  }
  // Recreate the active pack's empty workspace, unless the store build has no folder to put it in.
  if super::root::workspaces_root(&app).is_ok() {
    get_workspace_dir(&app)?;
  }
  Ok(())
}

/// The part of Delete My Data under app data: the workspaces, the practice ledger (the learner's record of their work,
/// so erasure is total, with the device key and the witness key, ledger/witness_key.rs), the record documents (progress, telemetry, trails), the crash reports, the log of the
/// mentor's answers (mentor/provenance.rs), the Work offline setting, the mentor model choices (every one declared in
/// mentor/settings.rs), the first-run records (mentor/first_run.rs) and the readiness profiles
/// (mentor/device_readiness.rs). What stays is not the learner's: the pack activations, the installed packs and their
/// seed record (`packs/.seeds.json`), the toolchains, the mentor model, and the store build's record of the workspace
/// folder (`workspace-root.json`). Split from the command so the suite runs it on a folder of its own.
pub(crate) fn remove_learner_data(base: &std::path::Path, workspaces: std::path::PathBuf) -> Result<(), String> {
  for dir in [workspaces, base.join("workspace"), base.join("ledger"), base.join("records"), base.join(crate::crash::DIR)] {
    if dir.exists() {
      std::fs::remove_dir_all(&dir).map_err(|e| e.to_string())?;
    }
  }
  let answers = crate::mentor::provenance::log_path(base);
  if answers.exists() {
    std::fs::remove_file(&answers).map_err(|e| e.to_string())?;
  }
  crate::offline::reset(base);
  // The learner's mentor settings (the model they chose, and the one chosen after a test of this computer), and what
  // Journeyman recorded about this computer (the first-run records, the readiness profiles).
  crate::mentor::settings::erase_all(base)?;
  crate::mentor::first_run::remove(&base.join("diagnostics"))?;
  crate::mentor::device_readiness::remove_profiles(base)?;
  Ok(())
}

/// Validate a webview-supplied workspace path: relative, no traversal, no plumbing, sane
/// charset. Every filesystem command goes through this — the webview is inside the app, but a
/// boundary that relies on the caller being polite is not a boundary (`../` reached the whole
/// home directory before this existed).
pub fn validate_workspace_rel_path(relative_path: &str) -> Result<(), String> {
  if relative_path.is_empty() || relative_path.len() > 200 {
    return Err("path must be 1-200 characters".into());
  }
  if relative_path.starts_with('/') || relative_path.contains('\\') {
    return Err("path must be relative, with forward slashes".into());
  }
  for segment in relative_path.split('/') {
    if segment.is_empty() || segment == "." || segment == ".." {
      return Err(format!("path segment not allowed: {segment:?}"));
    }
    if !segment.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) {
      return Err(format!("characters not allowed in segment: {segment:?}"));
    }
  }
  let first = relative_path.split('/').next().unwrap_or("");
  if WORKSPACE_INTERNAL.contains(&first) || first.starts_with('.') {
    return Err(format!("{first} belongs to the app's plumbing, not the workspace"));
  }
  Ok(())
}

/// Resolve a workspace-relative input path relative to `cwd` (which is also workspace-relative).
/// Returns the normalized relative path inside the workspace (where "" is the workspace root ~),
/// or an error if the path resolves outside the workspace.
pub fn resolve_workspace_path(cwd: &str, input_path: &str) -> Result<String, String> {
  let norm = input_path.replace('\\', "/");
  let trimmed = norm.trim();

  let (start_stack, parts): (Vec<&str>, Vec<&str>) = if trimmed == "~" || trimmed == "~/" || trimmed.is_empty() {
    (vec![], vec![])
  } else if let Some(rest) = trimmed.strip_prefix("~/") {
    (vec![], rest.split('/').collect())
  } else if trimmed.starts_with('/') {
    return Err("Journeyman's terminal works inside your workspace; ~ is your workspace.".into());
  } else {
    (
      cwd.split('/').filter(|s| !s.is_empty()).collect(),
      trimmed.split('/').collect(),
    )
  };

  let mut stack = start_stack;
  for seg in parts {
    if seg.is_empty() || seg == "." {
      continue;
    } else if seg == ".." {
      if stack.pop().is_none() {
        return Err("Journeyman's terminal works inside your workspace; ~ is your workspace.".into());
      }
    } else {
      stack.push(seg);
    }
  }

  let resolved = stack.join("/");
  if !resolved.is_empty() {
    validate_workspace_rel_path(&resolved)?;
  }
  Ok(resolved)
}

/// Follow the link at `current`, if it is one, to the canonical path it names. A link whose target does not exist yet
/// (a file the learner is about to write through it) is resolved too: its target is normalised (every `..` applied)
/// and its longest existing ancestor canonicalised, so the containment check that follows sees where a write would
/// land. An unresolved `ws/../outside/new.txt` used to pass that check component by component. A dangling link whose
/// target is itself a link is refused: where a write lands would depend on a link the check never followed.
fn resolve_symlink_step(current: &mut std::path::PathBuf, canonical_ws: &std::path::Path) -> Result<(), String> {
  if current.symlink_metadata().is_err() {
    return Ok(());
  }
  if let Ok(canon) = current.canonicalize() {
    *current = canon;
  } else if let Ok(target) = std::fs::read_link(&current) {
    let parent = current.parent().unwrap_or(canonical_ws).to_path_buf();
    let resolved = normalize_lexically(&if target.is_absolute() { target } else { parent.join(target) });
    if let Ok(canon) = resolved.canonicalize() {
      *current = canon;
    } else if resolved.symlink_metadata().is_ok() {
      return Err(OUTSIDE.to_string());
    } else {
      *current = canonical_existing_prefix(&resolved);
    }
  }
  Ok(())
}

const OUTSIDE: &str = "Journeyman's terminal works inside your workspace; ~ is your workspace.";

/// `path` with every `.` dropped and every `..` applied to what precedes it, without touching the disk.
fn normalize_lexically(path: &std::path::Path) -> std::path::PathBuf {
  let mut out = std::path::PathBuf::new();
  for component in path.components() {
    match component {
      std::path::Component::ParentDir => {
        out.pop();
      }
      std::path::Component::CurDir => {}
      other => out.push(other),
    }
  }
  out
}

/// The canonical form of `path`'s longest existing ancestor, with the rest (which does not exist) joined back on.
fn canonical_existing_prefix(path: &std::path::Path) -> std::path::PathBuf {
  let mut rest = Vec::new();
  let mut probe = path.to_path_buf();
  loop {
    if let Ok(canon) = probe.canonicalize() {
      return rest.iter().rev().fold(canon, |acc, part| acc.join(part));
    }
    match (probe.file_name().map(|n| n.to_os_string()), probe.parent().map(|p| p.to_path_buf())) {
      (Some(name), Some(parent)) => {
        rest.push(name);
        probe = parent;
      }
      _ => return path.to_path_buf(),
    }
  }
}

/// Helper to ensure a path remains within the canonicalized workspace directory.
/// Resolves symlinks (canonicalizing existing paths or resolving nearest existing ancestors for new paths),
/// and refuses unless the resulting path is strictly inside the canonicalized workspace.
pub fn contained_path(ws_dir: &std::path::Path, rel: &str) -> Result<std::path::PathBuf, String> {
  let canonical_ws = ws_dir.canonicalize().map_err(|_| OUTSIDE.to_string())?;

  let rel_path = std::path::Path::new(rel);
  let mut current = canonical_ws.clone();

  for component in rel_path.components() {
    match component {
      std::path::Component::Normal(c) => {
        current.push(c);
        resolve_symlink_step(&mut current, &canonical_ws)?;
      }
      std::path::Component::CurDir => {}
      std::path::Component::ParentDir => {
        current.pop();
      }
      std::path::Component::RootDir | std::path::Component::Prefix(_) => {
        return Err(OUTSIDE.to_string());
      }
    }
  }

  if current.starts_with(&canonical_ws) {
    Ok(current)
  } else {
    Err(OUTSIDE.to_string())
  }
}

/// `ws_dir/rel` for a write, move or removal the app makes on its own account (its plumbing under `.journeyman/`, a
/// pack's scaffold and lesson files, the archive, the scratch sweep), refused when any part of it that exists is a
/// symbolic link. The learner's programs run sandboxed with the workspace writable, so they can leave a link at any of
/// these names; the app runs unconfined, and following one would let a program write or delete outside the workspace.
/// The app never needs to go through a link here: these are paths it creates itself.
/// A folder of the app's own plumbing (`.journeyman/tmp`, `.journeyman` for the serve bridge), made if missing, with
/// any symbolic link a learner's program left on the way removed first: the folder belongs to the app, so a link there
/// is never the learner's work, and refusing instead would leave every later run broken. The returned path then has no
/// link in it ([`no_link_path`]); a program still running could put one back, which only the descriptor-based walk
/// would rule out.
pub fn plumbing_dir(ws_dir: &std::path::Path, rel: &str) -> Result<std::path::PathBuf, String> {
  let mut current = ws_dir.to_path_buf();
  for component in std::path::Path::new(rel).components() {
    match component {
      std::path::Component::Normal(c) => current.push(c),
      _ => return Err(format!("{rel}: not a plain path inside the workspace")),
    }
    if current.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) {
      std::fs::remove_file(&current).map_err(|e| format!("{}: {e}", current.display()))?;
    }
    match std::fs::create_dir(&current) {
      Ok(()) => {}
      Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && current.is_dir() => {}
      Err(e) => return Err(format!("{}: {e}", current.display())),
    }
  }
  no_link_path(ws_dir, rel)
}

pub fn no_link_path(ws_dir: &std::path::Path, rel: &str) -> Result<std::path::PathBuf, String> {
  let mut current = ws_dir.to_path_buf();
  for component in std::path::Path::new(rel).components() {
    match component {
      std::path::Component::Normal(c) => current.push(c),
      std::path::Component::CurDir => continue,
      _ => return Err(format!("{rel}: not a path inside the workspace")),
    }
    if current.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) {
      return Err(format!("{rel} goes through a link, which the app does not follow"));
    }
  }
  Ok(current)
}

/// Validate and resolve a working directory relative to the workspace.
pub fn resolve_working_dir(ws_dir: &std::path::Path, working_dir: Option<&str>) -> Result<std::path::PathBuf, String> {
  let Some(w) = working_dir else { return contained_path(ws_dir, ""); };
  if w.trim().is_empty() { return contained_path(ws_dir, ""); }
  let rel = resolve_workspace_path("", w)?;
  let target = contained_path(ws_dir, &rel)?;
  if !target.exists() || !target.is_dir() {
    return Err(format!("working directory does not exist: {w}"));
  }
  Ok(target)
}

/// The workspace's learner-visible files, plus each folder that holds none (reported with a trailing
/// `/`, so the tree can show an empty folder the learner just made). Sorted; past 2000 entries the list
/// is cut and ends with a marker the tree renders as "… more files not shown", never silently.
/// Build output a learner never edits, hidden from the tree at any depth: macOS debug symbols (`main.dSYM`, which
/// `rustc main.rs` writes beside `main`) and a Cargo `target` directory under a project of their own (Cargo marks
/// it with `CACHEDIR.TAG`, so a learner's own folder named `target` still shows).
fn is_build_output(path: &std::path::Path, name: &str) -> bool {
  name.ends_with(".dSYM") || (name == "target" && path.join("CACHEDIR.TAG").exists())
}

pub fn list_workspace_files_in(ws_dir: &std::path::Path) -> Vec<String> {
  let mut files = Vec::new();
  let mut stack = vec![ws_dir.to_path_buf()];
  while let Some(dir) = stack.pop() {
    let entries = match std::fs::read_dir(&dir) {
      Ok(e) => e,
      Err(_) => continue,
    };
    let mut valid_count = 0;
    for entry in entries.flatten() {
      let path = entry.path();
      let name = entry.file_name().to_string_lossy().into_owned();
      let rel = path
        .strip_prefix(ws_dir)
        .unwrap_or(&path)
        .to_string_lossy()
        .replace('\\', "/");
      let top = rel.split('/').next().unwrap_or("").to_string();
      if WORKSPACE_INTERNAL.contains(&top.as_str()) || name.starts_with('.') {
        continue;
      }
      let meta = path.symlink_metadata();
      let is_dir = meta.map(|m| m.is_dir()).unwrap_or(false);
      if is_dir && is_build_output(&path, &name) {
        continue;
      }
      valid_count += 1;
      if is_dir {
        stack.push(path);
      } else {
        files.push(rel);
      }
    }
    if valid_count == 0 && dir != ws_dir {
      let rel_dir = dir
        .strip_prefix(ws_dir)
        .unwrap_or(&dir)
        .to_string_lossy()
        .replace('\\', "/");
      let top = rel_dir.split('/').next().unwrap_or("").to_string();
      if !WORKSPACE_INTERNAL.contains(&top.as_str()) && !rel_dir.starts_with('.') {
        files.push(format!("{rel_dir}/"));
      }
    }
  }
  files.sort();
  if files.len() > 2000 {
    files.truncate(2000);
    files.push("… more files not shown".to_string());
  }
  files
}

/// Every learner-visible file and empty folder in the workspace, relative paths, sorted — the file tree's truth.
#[tauri::command]
pub(crate) fn list_workspace_files(app: tauri::AppHandle) -> Result<Vec<String>, String> {
  let ws_dir = get_workspace_dir(&app)?;
  Ok(list_workspace_files_in(&ws_dir))
}

/// Create an empty file (parents included) — the file tree's "New file". Refuses to overwrite:
/// creating is not truncating, and a slip of the finger must not erase work.
#[tauri::command]
pub(crate) fn create_workspace_file(
  app: tauri::AppHandle,
  relative_path: String,
) -> Result<(), String> {
  validate_workspace_rel_path(&relative_path)?;
  let ws_dir = get_workspace_dir(&app)?;
  let target = contained_path(&ws_dir, &relative_path)?;
  if target.exists() {
    return Err(format!("{relative_path} already exists"));
  }
  if let Some(parent) = target.parent() {
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
  }
  std::fs::write(target, "").map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn read_workspace_file(
  app: tauri::AppHandle,
  relative_path: String,
) -> Result<String, String> {
  validate_workspace_rel_path(&relative_path)?;
  let ws_dir = get_workspace_dir(&app)?;
  let target = contained_path(&ws_dir, &relative_path)?;
  if !target.exists() {
    return Err(format!("File {} not found in workspace", relative_path));
  }
  read_text_capped(&target, &relative_path)
}

/// The most of a file the editor or `cat` reads. A program may write files up to its file-size limit (as much as a
/// gigabyte), and reading one whole into a string, then into the webview, could exhaust memory.
const MAX_READ_BYTES: u64 = 16 * 1024 * 1024;

fn read_text_capped(target: &std::path::Path, shown_as: &str) -> Result<String, String> {
  let len = std::fs::metadata(target).map_err(|e| e.to_string())?.len();
  if len > MAX_READ_BYTES {
    return Err(format!("{shown_as} is {} MB, too large to open here (the limit is {} MB)", len / (1024 * 1024), MAX_READ_BYTES / (1024 * 1024)));
  }
  std::fs::read_to_string(target).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn write_workspace_file(
  app: tauri::AppHandle,
  relative_path: String,
  content: String,
) -> Result<(), String> {
  validate_workspace_rel_path(&relative_path)?;
  let ws_dir = get_workspace_dir(&app)?;
  let target = contained_path(&ws_dir, &relative_path)?;
  if let Some(parent) = target.parent() {
    if !parent.exists() {
      std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
  }
  // Written beside the file and moved into place, so a crash or a full disk never leaves the learner's file empty or
  // short; a failure says why in words (the editor shows it and keeps the file marked unsaved).
  crate::platform::atomic_file::write_atomic(&target, content.as_bytes())
    .map_err(|e| crate::platform::atomic_file::explain_write_error(&relative_path, &e))
}

/// Where a failed run's output is kept for the code map to explain (`codemap diagnose`): one fixed file in the
/// app's own folder, never a learner path, so the general write command's refusal of `.journeyman/` stands.
pub const LAST_RUN: &str = ".journeyman/diagnostics/last-run.txt";
const LAST_RUN_MAX: usize = 256 * 1024;

/// Keep a failed run's output (its end, when longer than the cap: a traceback is printed last) for diagnosis.
pub fn save_last_run_in(ws_dir: &std::path::Path, content: &str) -> Result<(), String> {
  let target = no_link_path(ws_dir, LAST_RUN)?;
  std::fs::create_dir_all(target.parent().expect("a fixed path with a parent")).map_err(|e| e.to_string())?;
  let mut start = content.len().saturating_sub(LAST_RUN_MAX);
  while !content.is_char_boundary(start) {
    start += 1;
  }
  std::fs::write(target, &content[start..]).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn save_last_run(app: tauri::AppHandle, content: String) -> Result<(), String> {
  save_last_run_in(&get_workspace_dir(&app)?, &content)
}

pub fn write_redirect_output(
  ws_dir: &std::path::Path,
  relative_path: &str,
  content: &str,
  append: bool,
) -> Result<(), String> {
  validate_workspace_rel_path(relative_path)?;
  let target = contained_path(ws_dir, relative_path)?;
  if let Some(parent) = target.parent() {
    if !parent.exists() {
      std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
  }
  if append {
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
      .create(true)
      .append(true)
      .open(target)
      .map_err(|e| e.to_string())?;
    file.write_all(content.as_bytes()).map_err(|e| e.to_string())
  } else {
    crate::platform::atomic_file::write_atomic(&target, content.as_bytes())
      .map_err(|e| crate::platform::atomic_file::explain_write_error(relative_path, &e))
  }
}

#[tauri::command]
pub(crate) fn append_workspace_file(
  app: tauri::AppHandle,
  relative_path: String,
  content: String,
) -> Result<(), String> {
  let ws_dir = get_workspace_dir(&app)?;
  write_redirect_output(&ws_dir, &relative_path, &content, true)
}

/// Rename/move a workspace file or folder — the file tree's "Rename". Both paths are validated
/// (workspace-relative, no plumbing, no `..`), the source must exist, and the destination must not:
/// a rename is never an overwrite.
#[tauri::command]
pub(crate) fn rename_workspace_file(
  app: tauri::AppHandle,
  from: String,
  to: String,
) -> Result<(), String> {
  validate_workspace_rel_path(&from)?;
  validate_workspace_rel_path(&to)?;
  let ws_dir = get_workspace_dir(&app)?;
  let src = contained_path(&ws_dir, &from)?;
  let dst = contained_path(&ws_dir, &to)?;
  if !src.exists() {
    return Err(format!("{from} does not exist"));
  }
  if dst.exists() {
    return Err(format!("{to} already exists"));
  }
  if let Some(parent) = dst.parent() {
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
  }
  std::fs::rename(src, dst).map_err(|e| e.to_string())
}

/// Delete without destroying: outside `archive/`, the file or folder moves to
/// `archive/deleted-<UTC stamp>/<path>`, the same visible-archive rule a layout migration follows. Under
/// `archive/` it is removed for good, since there is nowhere further to archive it to.
pub fn delete_workspace_file_in(
  ws_dir: &std::path::Path,
  relative_path: &str,
) -> Result<(), String> {
  validate_workspace_rel_path(relative_path)?;
  let target = contained_path(ws_dir, relative_path)?;
  if !target.exists() {
    return Err(format!("{relative_path} does not exist"));
  }
  let is_archive = relative_path == "archive" || relative_path.starts_with("archive/");
  if is_archive {
    if target.is_dir() {
      std::fs::remove_dir_all(&target).map_err(|e| e.to_string())
    } else {
      std::fs::remove_file(&target).map_err(|e| e.to_string())
    }
  } else {
    let secs = std::time::SystemTime::now()
      .duration_since(std::time::UNIX_EPOCH)
      .map(|d| d.as_secs())
      .unwrap_or(0);
    let stamp = super::portfolio::utc_stamp(secs);
    // Two deletes of one path within the same second would share a destination, and a rename over an
    // existing file replaces it on Unix, losing the first archived copy. Take the next free folder.
    let mut dest = no_link_path(ws_dir, &format!("archive/deleted-{stamp}/{relative_path}"))?;
    let mut n = 2;
    while dest.exists() {
      dest = no_link_path(ws_dir, &format!("archive/deleted-{stamp}-{n}/{relative_path}"))?;
      n += 1;
    }
    if let Some(parent) = dest.parent() {
      std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::rename(&target, &dest).map_err(|e| e.to_string())
  }
}

/// Delete a workspace file or folder (recursively) — the file tree's "Delete". Validated the same
/// way as every other workspace op, so it can never escape the workspace or touch the plumbing dirs.
#[tauri::command]
pub(crate) fn delete_workspace_file(
  app: tauri::AppHandle,
  relative_path: String,
) -> Result<(), String> {
  let ws_dir = get_workspace_dir(&app)?;
  delete_workspace_file_in(&ws_dir, &relative_path)
}

/// Create an (empty) folder — the file tree's "New folder". Idempotent create_dir_all; refuses to
/// clobber an existing FILE at that path.
#[tauri::command]
pub(crate) fn create_workspace_dir(
  app: tauri::AppHandle,
  relative_path: String,
) -> Result<(), String> {
  validate_workspace_rel_path(&relative_path)?;
  let ws_dir = get_workspace_dir(&app)?;
  let target = contained_path(&ws_dir, &relative_path)?;
  if target.is_file() {
    return Err(format!("{relative_path} is already a file"));
  }
  std::fs::create_dir_all(target).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn list_workspace_dir(
  app: tauri::AppHandle,
  relative_path: Option<String>,
  cwd: Option<String>,
) -> Result<Vec<String>, String> {
  let ws_dir = get_workspace_dir(&app)?;
  let target_rel = resolve_workspace_path(cwd.as_deref().unwrap_or(""), relative_path.as_deref().unwrap_or(""))?;
  let target_path = contained_path(&ws_dir, &target_rel)?;
  if !target_path.exists() {
    return Err(format!("ls: {target_rel}: No such file or directory"));
  }
  if target_path.is_file() {
    let name = target_path.file_name().unwrap_or_default().to_string_lossy().to_string();
    return Ok(vec![name]);
  }
  let entries = std::fs::read_dir(&target_path).map_err(|e| e.to_string())?;
  let mut items = Vec::new();
  for entry in entries.flatten() {
    let name = entry.file_name().to_string_lossy().into_owned();
    if WORKSPACE_INTERNAL.contains(&name.as_str()) || name.starts_with('.') {
      continue;
    }
    if entry.path().is_dir() {
      items.push(format!("{name}/"));
    } else {
      items.push(name);
    }
  }
  items.sort();
  Ok(items)
}

#[tauri::command]
pub(crate) fn create_workspace_dir_cwd(
  app: tauri::AppHandle,
  relative_path: String,
  cwd: Option<String>,
  create_parents: Option<bool>,
) -> Result<(), String> {
  let target_rel = resolve_workspace_path(cwd.as_deref().unwrap_or(""), &relative_path)?;
  if target_rel.is_empty() {
    return Err("cannot create root workspace directory".into());
  }
  let ws_dir = get_workspace_dir(&app)?;
  let target = contained_path(&ws_dir, &target_rel)?;
  if target.is_file() {
    return Err(format!("mkdir: '{relative_path}': File exists"));
  }
  let parents = create_parents.unwrap_or(false);
  if !parents {
    if let Some(parent) = target.parent() {
      if !parent.exists() {
        return Err(format!("mkdir: cannot create directory '{relative_path}': No such file or directory"));
      }
    }
  }
  std::fs::create_dir_all(target).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn touch_workspace_file(
  app: tauri::AppHandle,
  relative_path: String,
  cwd: Option<String>,
) -> Result<(), String> {
  let target_rel = resolve_workspace_path(cwd.as_deref().unwrap_or(""), &relative_path)?;
  let ws_dir = get_workspace_dir(&app)?;
  let target = contained_path(&ws_dir, &target_rel)?;
  if target.is_dir() {
    return Err(format!("touch: {relative_path}: Is a directory"));
  }
  if let Some(parent) = target.parent() {
    if !parent.exists() {
      std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
  }
  if target.exists() {
    let _ = std::fs::OpenOptions::new().write(true).open(&target);
  } else {
    std::fs::write(target, "").map_err(|e| e.to_string())?;
  }
  Ok(())
}

#[tauri::command]
pub(crate) fn cat_workspace_file(
  app: tauri::AppHandle,
  relative_path: String,
  cwd: Option<String>,
) -> Result<String, String> {
  let target_rel = resolve_workspace_path(cwd.as_deref().unwrap_or(""), &relative_path)?;
  let ws_dir = get_workspace_dir(&app)?;
  let target = contained_path(&ws_dir, &target_rel)?;
  if !target.exists() {
    return Err(format!("cat: {relative_path}: No such file or directory"));
  }
  if target.is_dir() {
    return Err(format!("cat: {relative_path}: Is a directory"));
  }
  read_text_capped(&target, &format!("cat: {relative_path}"))
}

#[tauri::command]
pub(crate) fn mv_workspace_file(
  app: tauri::AppHandle,
  from: String,
  to: String,
  cwd: Option<String>,
) -> Result<(), String> {
  let src_rel = resolve_workspace_path(cwd.as_deref().unwrap_or(""), &from)?;
  let dst_rel = resolve_workspace_path(cwd.as_deref().unwrap_or(""), &to)?;
  let ws_dir = get_workspace_dir(&app)?;
  let src = contained_path(&ws_dir, &src_rel)?;
  if !src.exists() {
    return Err(format!("mv: cannot stat '{from}': No such file or directory"));
  }
  let dst = contained_path(&ws_dir, &dst_rel)?;
  let final_dst = if dst.is_dir() {
    let filename = src.file_name().ok_or_else(|| "invalid source file name".to_string())?;
    let f_dst = dst.join(filename);
    let rel_final = f_dst
      .strip_prefix(&ws_dir)
      .map(|p| p.to_string_lossy().to_string())
      .unwrap_or_else(|_| f_dst.to_string_lossy().to_string());
    contained_path(&ws_dir, &rel_final)?
  } else {
    dst
  };
  if final_dst.exists() {
    return Err(format!("mv: destination '{to}' already exists"));
  }
  if let Some(parent) = final_dst.parent() {
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
  }
  std::fs::rename(src, final_dst).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn rm_workspace_file(
  app: tauri::AppHandle,
  relative_path: String,
  recursive: Option<bool>,
  cwd: Option<String>,
) -> Result<String, String> {
  let target_rel = resolve_workspace_path(cwd.as_deref().unwrap_or(""), &relative_path)?;
  let ws_dir = get_workspace_dir(&app)?;
  let target = contained_path(&ws_dir, &target_rel)?;
  if !target.exists() {
    return Err(format!("rm: cannot remove '{relative_path}': No such file or directory"));
  }
  let is_dir = target.is_dir();
  if is_dir && !recursive.unwrap_or(false) {
    return Err(format!("rm: {relative_path}: is a directory (use rm -r)"));
  }

  let is_archive = target_rel == "archive" || target_rel.starts_with("archive/");
  delete_workspace_file_in(&ws_dir, &target_rel)?;
  if is_archive {
    Ok(format!("removed '{relative_path}'"))
  } else {
    Ok(format!("archived '{relative_path}' to archive/"))
  }
}
