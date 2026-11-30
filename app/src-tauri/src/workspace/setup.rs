use super::*;
use crate::platform::ACTIVE_PACK;
use crate::toolchain;

/// The file the pre-split shared workspace used to record which toolchain scaffolded it. Only read
/// now, to hand that directory to the pack it belonged to (see `migrate_legacy_workspace`).
pub const LEGACY_WORKSPACE_MARKER: &str = ".journeyman-toolchain";

/// A one-time message about what `init_workspace` did to the learner's files (a layout migration),
/// taken by the frontend once and shown in the terminal.
pub static WORKSPACE_NOTICE: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// Scaffold the learner's workspace. Now the Rust adapter over the generic `scaffold_workspace`:
/// it resolves the bundled toolchain (for the vendored-sources path) and writes the Rust spec's
/// scaffold — `Cargo.toml` (edition 2024, create-once), `.cargo/config.toml` (rewritten each time,
/// only when vendored sources exist), and `src/main.rs` (create-once). Serve mode calls this; the
/// terminal path scaffolds through the same generic function inside `run_toolchain_command`.
/// Scaffold the workspace from a specific toolchain spec — the generic core shared by the command
/// and serve mode. Resolves the spec's toolchain root (for `${root}`/`${vendor}` in scaffold files).
pub(crate) fn scaffold_toolchain_workspace(
  app: &tauri::AppHandle,
  spec: &toolchain::Toolchain,
) -> Result<std::path::PathBuf, String> {
  let ws_dir = get_workspace_dir(app)?;
  let (_bin, toolchain_root) = toolchain::resolve_bundled_toolchain(app, spec);
  scaffold_workspace(spec, &ws_dir, toolchain_root.as_deref())?;
  Ok(ws_dir)
}

/// One-time migration from the old single shared workspace (`app_data_dir/workspace`) to per-pack
/// directories. If the legacy dir's marker names THIS toolchain and the pack's new directory is still
/// empty, its files move into the pack's directory and the legacy dir is removed. Otherwise nothing is
/// touched: a legacy workspace belonging to another pack waits for that pack, and existing per-pack
/// work is never overwritten. Returns whether it migrated. Pure over paths, for tests.
pub(crate) fn migrate_legacy_workspace(
  legacy: &std::path::Path,
  ws: &std::path::Path,
  identity: &str,
) -> bool {
  let owner = std::fs::read_to_string(legacy.join(LEGACY_WORKSPACE_MARKER))
    .ok()
    .map(|s| s.trim().to_string());
  if owner.as_deref() != Some(identity) {
    return false;
  }
  let ws_empty = std::fs::read_dir(ws).map(|mut d| d.next().is_none()).unwrap_or(true);
  if !ws_empty {
    return false;
  }
  if std::fs::create_dir_all(ws).is_err() {
    return false;
  }
  let Ok(entries) = std::fs::read_dir(legacy) else { return false };
  for entry in entries.flatten() {
    if entry.file_name() == LEGACY_WORKSPACE_MARKER {
      continue;
    }
    let _ = std::fs::rename(entry.path(), ws.join(entry.file_name()));
  }
  let _ = std::fs::remove_dir_all(legacy);
  true
}

#[tauri::command(async)]
pub(crate) fn init_workspace(
  app: tauri::AppHandle,
  toolchain: Option<toolchain::Toolchain>,
  pack_id: Option<String>,
) -> Result<String, String> {
  // The workspace is the ACTIVE pack's: rust-book scaffolds Cargo.toml + main.rs, PrismPath scaffolds
  // its flows, a reading-only or absent pack scaffolds nothing. The pack brings the files (its
  // `manifest.toolchain.workspace_scaffold`).
  //
  // Each pack now has its own directory, so a pack switch neither mixes nor deletes another pack's
  // files — the old shared dir wiped the previous pack's work whenever the toolchain changed. Setting
  // the active pack here, before scaffolding, is what routes every later file / terminal / sandbox
  // command to that pack's directory. Scaffold files are create-once, so re-init preserves work.
  if let Some(id) = pack_id.as_deref() {
    if !valid_pack_id(id) {
      return Err(format!("refusing an invalid pack id for a workspace directory: {id:?}"));
    }
  }
  *ACTIVE_PACK.lock().unwrap_or_else(|e| e.into_inner()) = pack_id;
  let ws = get_workspace_dir(&app)?;
  // What learner programs left in the scratch folder (`$TMPDIR`, sandbox.rs) in earlier sessions: old entries only, and
  // not while a program is running.
  {
    let ws = ws.clone();
    std::thread::spawn(move || {
      crate::platform::sweep::sweep_workspace_tmp(&ws, crate::execution::interactive::is_running());
    });
  }
  if let Some(spec) = toolchain {
    let identity = spec.id.clone().unwrap_or_else(|| spec.kind.clone());
    migrate_legacy_workspace(&app_data_base(&app).join("workspace"), &ws, &identity);
    // A new layout moves the learner's files to archive/ BEFORE the scaffold writes the new root, so
    // create-once scaffold files are never blocked by (or mixed into) the old project.
    if let Some(layout) = spec.workspace_layout.as_deref() {
      let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
      if let Some(notice) = portfolio::migrate_layout(&ws, layout, &portfolio::utc_stamp(now))? {
        *WORKSPACE_NOTICE.lock().unwrap_or_else(|e| e.into_inner()) = Some(notice);
      }
    }
    scaffold_toolchain_workspace(&app, &spec)?;
    let requires_bundled = spec.fulfill.as_deref() != Some("host")
      && (spec.fulfill.as_deref() == Some("bundled") || spec.bundle_dir.is_some());
    if requires_bundled {
      // Whether the toolchain exists anywhere, without copying it: on a first start the placement into app data
      // copies the whole interpreter (8,989 files, about 8 s on Windows, measured 2026-10-21), and the workspace's
      // files used to wait for it. It now runs in the background; a command run meanwhile waits for it there.
      let bin = spec.binary.clone().unwrap_or_else(|| "cargo".into());
      let roots = toolchain::toolchain_search_roots(&app, &spec);
      let (_bin, found) = toolchain::resolve_toolchain_in_roots(&roots, &bin);
      let root = found.or_else(|| toolchain::resolve_host_bundle_root(&roots, &spec));
      {
        let (app, spec) = (app.clone(), spec.clone());
        std::thread::spawn(move || {
          // Nothing waits on this thread, so what it found is logged here (a failed copy is logged where it happens,
          // in `ensure_toolchain_cached`): dropped, a toolchain that resolved nowhere showed only as a later command
          // that could not find it.
          let (bin, root) = toolchain::resolve_bundled_toolchain(&app, &spec);
          match root {
            Some(root) => log::info!("toolchain [{}] resolved in the background at {}", spec.id.as_deref().unwrap_or("?"), root.display()),
            None => log::warn!(
              "toolchain [{}] did not resolve in the background: no bundled root holds {}; commands will look for it on the host",
              spec.id.as_deref().unwrap_or("?"),
              bin.display()
            ),
          }
        });
      }
      if root.is_none() {
        let roots = toolchain::toolchain_search_roots(&app, &spec);
        let existing = toolchain::find_first_existing_dir(&roots);
        let path_info = match existing {
          Some(p) => format!("\nInstall path: {}", p.display()),
          None => String::new(),
        };
        let src_info = match &spec.source_url {
          Some(url) => format!("\nSource: {url}"),
          None => String::new(),
        };
        let bin_name = spec.binary.as_deref().unwrap_or("cargo");
        let notice = format!(
          "[journeyman] The pack's toolchain ({bin_name}) is not installed.{path_info}{src_info}\nTo install it, run tools/fetch-toolchain.py or download the toolchain bundle for this pack."
        );
        *WORKSPACE_NOTICE.lock().unwrap_or_else(|e| e.into_inner()) = Some(notice);
      }
    }
  }
  Ok(ws.to_string_lossy().to_string())
}

#[tauri::command]
pub(crate) fn take_workspace_notice() -> Option<String> {
  WORKSPACE_NOTICE.lock().unwrap_or_else(|e| e.into_inner()).take()
}

/// Apply a lesson's files to the active workspace in their ownership modes (gate, starter, reference).
/// See `portfolio.rs`. The frontend passes the pack's bytes with their sha256; every path goes through
/// the same validator as a learner's own writes, so a pack cannot write the app's plumbing either.
#[tauri::command]
pub(crate) fn materialize_files(
  app: tauri::AppHandle,
  files: Vec<portfolio::PortfolioFile>,
  archive_label: Option<String>,
  retire: Option<Vec<String>>,
) -> Result<portfolio::MaterializeReport, String> {
  let ws_dir = get_workspace_dir(&app)?;
  let mut report = portfolio::materialize_in(&ws_dir, &files, archive_label.as_deref(), validate_workspace_rel_path)?;
  report.retired = portfolio::retire_in(&ws_dir, &retire.unwrap_or_default(), &files, validate_workspace_rel_path)?;
  // A lesson's delivery (it carries gate files; a checkpoint carries only references) also clears the
  // pack's tests the lesson does not keep that the index cannot name, such as an older pack version's.
  if files.iter().any(|f| f.mode == portfolio::FileMode::Gate) {
    for p in portfolio::sweep_stale_gate_tests_in(&ws_dir, &files)? {
      if !report.retired.contains(&p) {
        report.retired.push(p);
      }
    }
  }
  Ok(report)
}

/// A pack's scaffold path must stay inside the workspace: relative, forward slashes, no empty,
/// `.` or `..` segment. Unlike a learner path it may name a dot-directory (`.cargo/config.toml`),
/// which is why `validate_workspace_rel_path` is not the check here.
pub(crate) fn scaffold_path_ok(path: &str) -> bool {
  toolchain::pack_rel_path_ok(path)
}

/// Scaffold a fresh workspace from a spec — the generic form of `init_workspace`. Files self-skip
/// when their `${…}` placeholders can't resolve (e.g. `.cargo/config.toml` without vendored
/// sources); `overwrite: false` files are never clobbered once a learner has them.
pub(crate) fn scaffold_workspace(
  spec: &toolchain::Toolchain,
  ws_dir: &std::path::Path,
  toolchain_root: Option<&std::path::Path>,
) -> Result<(), String> {
  // Only what the pack declares is written, and only inside the workspace. (This once also wrote a
  // Rust vendored-sources config into the toolchain root's `.cargo/` for any pack: Rust behaviour in
  // a generic path, outside the workspace, into a directory that is read-only in a signed bundle.
  // The rust-book pack declares the same file as a workspace scaffold, and cargo finds it there.)
  let vendor = toolchain::vendor_beside(toolchain_root);
  for file in &spec.workspace_scaffold {
    let content = match toolchain::resolve_placeholders(&file.content, toolchain_root, vendor.as_deref(), ws_dir)
    {
      Some(c) => c,
      None => continue, // a placeholder this host can't fill — the file does not apply here
    };
    if !scaffold_path_ok(&file.path) {
      return Err(format!("pack scaffold path not allowed: {:?}", file.path));
    }
    // Never through a link a learner's program left at `.cargo` or the file itself (fs::no_link_path).
    let dest = super::fs::no_link_path(ws_dir, &file.path)?;
    if dest.exists() && !file.overwrite {
      continue;
    }
    if let Some(parent) = dest.parent() {
      std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&dest, content).map_err(|e| e.to_string())?;
  }
  Ok(())
}
