//! Locates and caches the required toolchain binaries across host and bundled sources.

use tauri::Manager;
use crate::platform::ACTIVE_PACK;
use super::*;

/// A bundle may keep its files one level down, in `<triple>/sysroot/`, and must when it is a Rust
/// toolchain: rustc locates its own sysroot from where its driver library sits, and when that directory
/// is NAMED after the host triple (`.../aarch64-unknown-linux-gnu/lib/librustc_driver.so`) it assumes
/// the internal `lib/rustlib/<triple>/lib` layout and climbs three directories too far. Every rustc
/// then needed `--sysroot`, and rustdoc, which cannot be told, could not find rustc: any crate with a
/// doc example failed `cargo test`. A sysroot directory not named after the triple avoids the
/// heuristic entirely. Lookups try this subdirectory first, then the bundle directory itself.
pub const BUNDLE_SYSROOT_SUBDIR: &str = "sysroot";
/// The file a pack's fetch tool writes at a toolchain's root: one line naming what the toolchain holds. Placement
/// compares it with the installed copy's and replaces a copy that differs.
pub const TOOLCHAIN_STAMP: &str = ".journeyman-stamp";

pub fn get_target_triple() -> &'static str {
  if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
    "x86_64-unknown-linux-gnu"
  } else if cfg!(all(target_os = "linux", target_arch = "aarch64")) {
    "aarch64-unknown-linux-gnu"
  } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
    "x86_64-apple-darwin"
  } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
    "aarch64-apple-darwin"
  } else if cfg!(all(target_os = "windows", target_arch = "x86_64")) {
    "x86_64-pc-windows-msvc"
  } else if cfg!(all(target_os = "windows", target_arch = "aarch64")) {
    "aarch64-pc-windows-msvc"
  } else {
    "unknown"
  }
}

pub fn resolve_bundled_cargo(app: &tauri::AppHandle) -> (std::path::PathBuf, Option<std::path::PathBuf>) {
  let triple = get_target_triple();
  let cargo_name = if cfg!(windows) { "cargo.exe" } else { "cargo" };
  let rustc_name = if cfg!(windows) { "rustc.exe" } else { "rustc" };

  let mut candidate_roots = Vec::new();

  if let Ok(res_dir) = app.path().resource_dir() {
    candidate_roots.push(res_dir.join("toolchain").join(triple));
  }
  if let Ok(exe_path) = std::env::current_exe() {
    if let Some(exe_dir) = exe_path.parent() {
      candidate_roots.push(exe_dir.join("toolchain").join(triple));
    }
  }
  candidate_roots.push(std::path::PathBuf::from("src-tauri").join("toolchain").join(triple));
  candidate_roots.push(std::path::PathBuf::from("app").join("src-tauri").join("toolchain").join(triple));
  candidate_roots.push(std::path::PathBuf::from("toolchain").join(triple));

  for root in candidate_roots {
    let cargo_bin = root.join("bin").join(cargo_name);
    let rustc_bin = root.join("bin").join(rustc_name);
    if cargo_bin.exists() && rustc_bin.exists() {
      return (cargo_bin, Some(root));
    }
  }

  (std::path::PathBuf::from("cargo"), None)
}

/// Substitute `${root}` / `${vendor}` / `${ws}` in a spec string. Returns `None` if the string
/// needs a `${root}`/`${vendor}` that is absent — the caller then SKIPS that env/bind/scaffold-file,
/// which is how "write `.cargo/config.toml` only when vendored sources exist" and "set `RUSTC` only
/// when a bundled toolchain is present" fall out of the data instead of Rust-specific `if`s.
pub fn resolve_placeholders(
  s: &str,
  root: Option<&std::path::Path>,
  vendor: Option<&std::path::Path>,
  ws: &std::path::Path,
) -> Option<String> {
  let mut out = s.to_string();
  for (needle, val) in [("${root}", root), ("${vendor}", vendor)] {
    if out.contains(needle) {
      let p = val?;
      out = out.replace(needle, &plain_path(&p.to_string_lossy()));
    }
  }
  Some(out.replace("${ws}", &ws.to_string_lossy()))
}

/// A path as Windows accepts it with `/` appended: the verbatim prefix `\\?\` (which `canonicalize` adds on
/// Windows) turns off Windows' `/` handling, so `${root}/bin/rustc` after `\\?\C:\...` names no file (os error 123).
/// `\\?\C:\x` becomes `C:\x` and `\\?\UNC\server\share` becomes `\\server\share`; any other path is unchanged.
pub fn plain_path(p: &str) -> String {
  if let Some(rest) = p.strip_prefix(r"\\?\UNC\") {
    return format!(r"\\{rest}");
  }
  match p.strip_prefix(r"\\?\") {
    Some(rest) if rest.len() >= 2 && rest.as_bytes()[1] == b':' => rest.to_string(),
    _ => p.to_string(),
  }
}

/// Whether a toolchain spec refers to vendored sources anywhere (`${vendor}` in a bind, env or scaffold).
pub fn spec_uses_vendor(spec: &toolchain::Toolchain) -> bool {
  serde_json::to_string(spec).map(|j| j.contains("${vendor}")).unwrap_or(false)
}

/// The vendored-sources dir beside a bundled toolchain root, if it exists — the one `${vendor}`
/// resolves to. Same resolution `SandboxProfile::detect` uses, so the two never disagree.
pub fn vendor_beside(root: Option<&std::path::Path>) -> Option<std::path::PathBuf> {
  // `<pack>/vendor` beside `<pack>/<triple>`, or one level further up when the root is the
  // `<triple>/sysroot` layout (see BUNDLE_SYSROOT_SUBDIR).
  let parent = root.and_then(|r| r.parent())?;
  [parent.join("vendor"), parent.parent()?.join("vendor")].into_iter().find(|v| v.exists())
}

/// The ordered roots a toolchain bundle may live under, most-authoritative first.
///
/// The **writable per-user cache** (`app_data_dir/<bundle_dir>/<triple>`) comes FIRST because it is
/// the only location a PACKAGED app can use: a signed `.app`/AppImage keeps `resource_dir` read-only
/// and — since #34 — no longer ships a toolchain in it, so a pack-provided toolchain must be placed
/// into a writable path the app owns. Dev keeps working through the resource, exe, and repo-relative
/// roots that follow (the checkout still carries `src-tauri/<bundle_dir>/<triple>`), and the empty
/// cache simply falls through to them. Split from the AppHandle so resolution order — including the
/// host fallback — is unit-tested without a running Tauri app.
/// The pack whose workspace and toolchain are active (set by `init_workspace`), if any.
pub(crate) fn active_pack() -> Option<String> {
  ACTIVE_PACK.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// The shell checkout this binary was built from, as a place to find the dev mirror `pack:place` fills
/// (`src-tauri/toolchains/<pack>/<triple>`), in debug builds and QA (`qa-bridge`) builds only. The other roots that
/// reach the mirror are relative to the working directory, so a QA build started from anywhere else (its own data
/// folder, a launcher) found no toolchain and the QA data folder needed one copied in by hand. A release build never
/// looks here: it resolves from its bundle and its app-data cache alone.
pub(crate) fn dev_checkout_base() -> Option<std::path::PathBuf> {
  cfg!(any(debug_assertions, feature = "qa-bridge")).then(|| std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")))
}

/// Toolchain roots that belong to the ACTIVE pack alone: `toolchains/<pack-id>/<triple>` (and the
/// triple-less `toolchains/<pack-id>` a host-fulfilled bundle uses) in the writable cache, the
/// resource dir, beside the exe, and the dev mirror `src-tauri/toolchains/<pack-id>`. Two packs that
/// both bring a toolchain no longer share a directory: before this, the cache was
/// `app_data/<bundle_dir>/<triple>` with bundle_dir defaulting to "toolchain", so the second pack's
/// placement failed on an occupied directory and a resolved `${root}` could land in another pack's
/// files. Empty when no pack is active.
pub fn pack_scoped_toolchain_roots(app: &tauri::AppHandle) -> Vec<std::path::PathBuf> {
  let Some(pack) = active_pack() else { return Vec::new() };
  let mut bases: Vec<std::path::PathBuf> = Vec::new();
  if let Ok(data_dir) = app.path().app_data_dir() {
    bases.push(data_dir);
  }
  if let Ok(res_dir) = app.path().resource_dir() {
    bases.push(res_dir);
  }
  if let Some(exe_dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf())) {
    bases.push(exe_dir);
  }
  bases.push(std::path::PathBuf::from("src-tauri"));
  bases.push(std::path::PathBuf::from("app").join("src-tauri"));
  bases.extend(dev_checkout_base());
  scoped_roots_under(&bases, &pack, get_target_triple())
}

/// `toolchains/<pack>/<triple>` under each base, then the triple-less `toolchains/<pack>` under each.
pub(crate) fn scoped_roots_under(bases: &[std::path::PathBuf], pack: &str, triple: &str) -> Vec<std::path::PathBuf> {
  let scoped = std::path::PathBuf::from("toolchains").join(pack);
  let mut roots: Vec<std::path::PathBuf> = bases.iter().map(|b| b.join(&scoped).join(triple)).collect();
  roots.extend(bases.iter().map(|b| b.join(&scoped)));
  roots
}

/// Resolve by content across every root (the active pack's own come first, so its toolchain wins;
/// a pre-namespacing install still resolves during migration), but take the blind "first existing
/// directory" fallback only from the active pack's own roots, so `${root}` never points into another
/// pack's toolchain. With no active pack this is exactly `resolve_toolchain_root`.
pub fn resolve_toolchain_root_scoped(
  all: &[std::path::PathBuf],
  scoped: &[std::path::PathBuf],
  binary: &str,
  has_bundle_dir: bool,
  allow_host_fallback: bool,
) -> (std::path::PathBuf, Option<std::path::PathBuf>) {
  let (bin, root) = resolve_toolchain_in_roots(all, binary);
  if root.is_some() {
    return (bin, root);
  }
  let fallback_roots = if scoped.is_empty() { all } else { scoped };
  resolve_toolchain_root(fallback_roots, binary, has_bundle_dir, allow_host_fallback)
}

pub fn toolchain_search_roots(
  app: &tauri::AppHandle,
  spec: &toolchain::Toolchain,
) -> Vec<std::path::PathBuf> {
  let triple = get_target_triple();
  let bundle_dir = spec.bundle_dir.clone().unwrap_or_else(|| "toolchain".into());
  // The active pack's own roots first; the legacy shared `bundle_dir` roots after, for installs made
  // before toolchains were namespaced (content-validated lookups only — see resolve_toolchain_root_scoped).
  let mut roots: Vec<std::path::PathBuf> = pack_scoped_toolchain_roots(app);

  // Writable per-user cache — a place/first-run step drops the pack's declared toolchain here; this
  // is what makes the pack (not host `cargo`) the toolchain provider in a packaged build.
  if let Ok(data_dir) = app.path().app_data_dir() {
    roots.push(data_dir.join(&bundle_dir).join(triple));
  }
  // Content-addressed resource cache, when a pack pins a hash (read-only; dev / future bundling).
  if let Some(hash) = &spec.hash {
    if let Ok(res_dir) = app.path().resource_dir() {
      roots.push(res_dir.join("toolchains").join(hash));
    }
  }
  // In-resource / dev layout: <resource>/<bundle_dir>/<triple>, then the exe dir, then repo-relative.
  if let Ok(res_dir) = app.path().resource_dir() {
    roots.push(res_dir.join(&bundle_dir).join(triple));
  }
  if let Ok(exe_path) = std::env::current_exe() {
    if let Some(exe_dir) = exe_path.parent() {
      roots.push(exe_dir.join(&bundle_dir).join(triple));
    }
  }
  roots.push(std::path::PathBuf::from("src-tauri").join(&bundle_dir).join(triple));
  roots.push(std::path::PathBuf::from("app").join("src-tauri").join(&bundle_dir).join(triple));
  roots.push(std::path::PathBuf::from(&bundle_dir).join(triple));

  // Triple-less fallback candidate roots (<res_dir>/<bundle_dir>, <exe_dir>/<bundle_dir>,
  // <app_data>/<bundle_dir>, src-tauri/<bundle_dir>, app/src-tauri/<bundle_dir>, <bundle_dir>)
  if let Ok(res_dir) = app.path().resource_dir() {
    roots.push(res_dir.join(&bundle_dir));
  }
  if let Ok(exe_path) = std::env::current_exe() {
    if let Some(exe_dir) = exe_path.parent() {
      roots.push(exe_dir.join(&bundle_dir));
    }
  }
  if let Ok(data_dir) = app.path().app_data_dir() {
    roots.push(data_dir.join(&bundle_dir));
  }
  roots.push(std::path::PathBuf::from("src-tauri").join(&bundle_dir));
  roots.push(std::path::PathBuf::from("app").join("src-tauri").join(&bundle_dir));
  roots.push(std::path::PathBuf::from(&bundle_dir));

  roots
}

/// Pick the first root that actually holds `bin/<binary>`, else fall back to the host binary on
/// `PATH` (returned as `(binary, None)`). Pure over the root list so both the bundled-wins ordering
/// and the host fallback are provable in a unit test.
/// The file name a toolchain binary has on this platform — `cargo` on unix, `cargo.exe` on Windows.
/// Both the resolver and placement check roots with this; a test fixture must plant the same name.
pub fn platform_bin_name(binary: &str) -> String {
  format!("{binary}{}", std::env::consts::EXE_SUFFIX)
}

/// Where a toolchain root keeps its binaries: `bin/` on every platform, and on Windows the root itself too, where a
/// standalone CPython keeps `python.exe` beside its DLLs and `Lib` (a copy moved into `bin/` would not find them, and a
/// resolver that only looked in `bin/` never found the pack's Python on Windows, so the host's ran instead).
pub fn toolchain_bin_dirs(root: &std::path::Path) -> Vec<std::path::PathBuf> {
  let mut dirs = vec![root.join("bin")];
  if cfg!(windows) {
    dirs.push(root.to_path_buf());
  }
  dirs
}

/// The toolchain binary under `root`, wherever this platform's layout keeps it.
pub fn toolchain_bin(root: &std::path::Path, bin_name: &str) -> Option<std::path::PathBuf> {
  toolchain_bin_dirs(root).into_iter().map(|d| d.join(bin_name)).find(|p| p.exists())
}

pub fn resolve_toolchain_in_roots(
  roots: &[std::path::PathBuf],
  binary: &str,
) -> (std::path::PathBuf, Option<std::path::PathBuf>) {
  let bin_name = platform_bin_name(binary);
  for base in roots {
    for root in [base.join(BUNDLE_SYSROOT_SUBDIR), base.clone()] {
      if let Some(bin) = toolchain_bin(&root, &bin_name) {
        return (bin, Some(root));
      }
    }
  }
  (std::path::PathBuf::from(binary), None)
}

/// Find the first existing directory in candidate search roots.
pub fn find_first_existing_dir(roots: &[std::path::PathBuf]) -> Option<std::path::PathBuf> {
  roots.iter().find(|r| r.is_dir()).cloned()
}

/// Resolve the toolchain binary and root directory from candidate search roots.
/// Prefers a root holding `bin/<binary>`. If none exists but a bundled toolchain is declared
/// (bundle_dir is present), falls back to the host binary with the first existing root directory.
/// The binary a `fulfill: host` toolchain actually runs, resolved on PATH. Two Windows facts bite:
/// `python3.exe` on a stock PATH is a 0-byte Microsoft Store *execution alias* that prints "Python
/// was not found" (a python.org install is `python.exe`), and any name can resolve into that
/// WindowsApps alias directory. So on Windows: search PATH for a real file, skip WindowsApps aliases,
/// and let `python3` fall back to `python`. Elsewhere this is the identity — PATH lookup at spawn
/// time is correct on unix.
pub(crate) fn resolve_host_binary(binary: &str) -> std::path::PathBuf {
  // Inside the App Sandbox `/usr/bin/python3` is an `xcrun` shim that refuses to run; the Command
  // Line Tools' own interpreter works (measured). A host-python pack resolves to it directly.
  if crate::flavor::APP_SANDBOXED && (binary == "python3" || binary == "python") {
    let clt = crate::flavor::clt_python3();
    if clt.is_file() {
      return clt;
    }
  }
  if !cfg!(windows) {
    return std::path::PathBuf::from(binary);
  }
  let mut candidates = vec![binary.to_string()];
  if binary == "python3" {
    candidates.push("python".into());
  }
  let path = std::env::var_os("PATH").unwrap_or_default();
  for cand in &candidates {
    let file = format!("{cand}{}", std::env::consts::EXE_SUFFIX);
    for dir in std::env::split_paths(&path) {
      let p = dir.join(&file);
      let is_store_alias = p.to_string_lossy().to_ascii_lowercase().contains("\\windowsapps\\");
      if p.is_file() && !is_store_alias {
        return p;
      }
    }
  }
  std::path::PathBuf::from(binary)
}

pub fn resolve_toolchain_root(
  roots: &[std::path::PathBuf],
  binary: &str,
  has_bundle_dir: bool,
  allow_host_fallback: bool,
) -> (std::path::PathBuf, Option<std::path::PathBuf>) {
  let (bin, root) = resolve_toolchain_in_roots(roots, binary);
  if root.is_some() {
    return (bin, root);
  }
  if allow_host_fallback {
    let host_bin = resolve_host_binary(binary);
    if has_bundle_dir {
      (host_bin, find_first_existing_dir(roots))
    } else {
      (host_bin, None)
    }
  } else {
    (std::path::PathBuf::from(binary), None)
  }
}

/// Recursively copy `src` into `dst`, preserving symlinks and Unix permissions (so `bin/cargo` stays
/// executable). Used to promote a pack's toolchain into the writable cache; kept small and pure so
/// the copy is unit-tested without a toolchain.
pub fn copy_dir_all(src: &std::path::Path, dst: &std::path::Path) -> std::io::Result<()> {
  std::fs::create_dir_all(dst)?;
  for entry in std::fs::read_dir(src)? {
    let entry = entry?;
    let from = entry.path();
    let to = dst.join(entry.file_name());
    let ft = entry.file_type()?;
    if ft.is_symlink() {
      // Preserve the link itself (a rust toolchain has some) rather than dereferencing it.
      #[cfg(unix)]
      {
        let target = std::fs::read_link(&from)?;
        let _ = std::fs::remove_file(&to);
        std::os::unix::fs::symlink(target, &to)?;
      }
      #[cfg(not(unix))]
      {
        std::fs::copy(&from, &to)?;
      }
    } else if ft.is_dir() {
      copy_dir_all(&from, &to)?;
    } else {
      std::fs::copy(&from, &to)?;
    }
  }
  Ok(())
}

/// Pure core of automatic placement: if `cache_root` does not already hold `bin/<bin_name>`, copy the
/// first `source` that does into `cache_root` and return that source. Atomic — the copy lands in a
/// sibling temp dir and is renamed into place, so a crash mid-copy never leaves a half-tree the
/// resolver would trust. Returns `Ok(None)` when the cache is already populated or no source carries
/// the toolchain. Split from the AppHandle so the whole promote-once behavior is unit-tested with
/// plain directories.
pub fn place_toolchain_into_cache(
  cache_root: &std::path::Path,
  sources: &[std::path::PathBuf],
  bin_name: &str,
) -> std::io::Result<Option<std::path::PathBuf>> {
  let sysroot_dir = cache_root.join(BUNDLE_SYSROOT_SUBDIR);
  if toolchain_bin(&sysroot_dir, bin_name).is_some() {
    // Already placed. A source whose stamp (what its toolchain holds, written by the pack's fetch tool) differs
    // from the placed copy's is a newer toolchain: the copy is replaced. Without a stamp the copy stays, as before
    // (a run on 2026-10-14 used a copy made before the pack added its OpenTelemetry wheels).
    let placed_stamp = std::fs::read(sysroot_dir.join(TOOLCHAIN_STAMP)).ok();
    let newer = sources.iter().find_map(|s| {
      [s.join(BUNDLE_SYSROOT_SUBDIR), s.clone()]
        .into_iter()
        .find(|root| toolchain_bin(root, bin_name).is_some())
        .and_then(|root| std::fs::read(root.join(TOOLCHAIN_STAMP)).ok())
    });
    match newer {
      Some(stamp) if Some(&stamp) != placed_stamp.as_ref() => {
        std::fs::remove_dir_all(cache_root)?;
      }
      _ => return Ok(None), // idempotent
    }
  }

  // Stale layout migration: cache holds old layout (bin/ directly under triple)
  if cache_root.join("bin").join(bin_name).exists() {
    let old_tmp = cache_root.with_extension("migrating_old_layout");
    let _ = std::fs::remove_dir_all(&old_tmp);
    std::fs::rename(cache_root, &old_tmp)?;
    std::fs::create_dir_all(cache_root)?;
    std::fs::rename(&old_tmp, &sysroot_dir)?;
    return Ok(Some(cache_root.to_path_buf()));
  }

  let Some(source) = sources.iter().find(|s| {
    toolchain_bin(&s.join(BUNDLE_SYSROOT_SUBDIR), bin_name).is_some() || toolchain_bin(s, bin_name).is_some()
  }) else {
    return Ok(None); // nothing to place; the host fallback will apply
  };

  let is_sysroot_src = toolchain_bin(&source.join(BUNDLE_SYSROOT_SUBDIR), bin_name).is_some();
  let tmp = cache_root.with_extension("placing");
  let _ = std::fs::remove_dir_all(&tmp);
  if let Some(parent) = cache_root.parent() {
    std::fs::create_dir_all(parent)?;
  }

  if is_sysroot_src {
    if let Err(e) = copy_dir_all(source, &tmp) {
      let _ = std::fs::remove_dir_all(&tmp);
      return Err(e);
    }
  } else {
    let tmp_sys = tmp.join(BUNDLE_SYSROOT_SUBDIR);
    if let Err(e) = copy_dir_all(source, &tmp_sys) {
      let _ = std::fs::remove_dir_all(&tmp);
      return Err(e);
    }
  }

  std::fs::rename(&tmp, cache_root)?;
  Ok(Some(source.clone()))
}

/// Automatic placement (#34): if a pack declares a bundled toolchain and the writable per-user cache
/// does not hold it yet, promote it there from wherever it was delivered (a bundled resource, a
/// downloaded pack dir, or the dev checkout). This is what makes "everything the learner needs lives
/// in the pack" true on a packaged app — the pack ships the bytes, the shell installs them into a
/// location the sandbox can run, with no manual step. A failure is logged and the cache left absent,
/// so resolution simply falls back to the host binary.
pub fn ensure_toolchain_cached(app: &tauri::AppHandle, spec: &toolchain::Toolchain, binary: &str) {
  // One placement at a time: the first start places in the background (init_workspace) while a command the learner
  // runs meanwhile resolves through here too, and must wait for that copy rather than start a second one beside it.
  static PLACING: std::sync::Mutex<()> = std::sync::Mutex::new(());
  let _placing = PLACING.lock().unwrap_or_else(|e| e.into_inner());
  let bin_name = platform_bin_name(binary);
  let bundle_dir = spec.bundle_dir.clone().unwrap_or_else(|| "toolchain".into());
  let triple = get_target_triple();
  // The cache is namespaced by pack (`toolchains/<pack-id>`), so each pack's toolchain has its own
  // home; a legacy shared cache still serves as a placement SOURCE, which migrates it on first run.
  let cache_bundle = match app.path().app_data_dir() {
    Ok(d) => match active_pack() {
      Some(pack) => d.join("toolchains").join(pack),
      None => d.join(&bundle_dir),
    },
    Err(_) => return, // no writable home — resolution will use the read-only roots or host
  };
  let cache_root = cache_bundle.join(triple);
  // Every search root except the cache itself is a candidate delivery source.
  let sources: Vec<std::path::PathBuf> = toolchain_search_roots(app, spec)
    .into_iter()
    .filter(|r| *r != cache_root)
    .collect();

  // 1) The per-triple toolchain (cargo/rustc + sysroot).
  match place_toolchain_into_cache(&cache_root, &sources, &bin_name) {
    Ok(Some(source)) => log::info!(
      "placed toolchain [{}] {} -> {}",
      spec.id.as_deref().unwrap_or("?"),
      source.display(),
      cache_root.display()
    ),
    Ok(None) => {}
    Err(e) => {
      log::warn!("toolchain placement failed ({e}); falling back to host on PATH");
      return;
    }
  }

  // 2) The vendored crate sources that sit BESIDE the triple dir. `${vendor}` resolves to
  //    `<toolchain_root>.parent()/vendor` (vendor_beside), so once the toolchain resolves from the
  //    cache the offline sources must be cached beside it — else a lesson with real deps (rand, trpl)
  //    can't compile offline. Shared across triples, so promoted once next to the bundle.
  //    Only a pack whose manifest uses `${vendor}` gets them: the search roots reach other packs' dev mirrors,
  //    and the Python pack once received the Rust pack's 210 crates, which then disagreed with its sandbox
  //    binds and aborted the dev app (2026-10-13).
  let cache_vendor = cache_bundle.join("vendor");
  if !cache_vendor.exists() && spec_uses_vendor(spec) {
    let vendor_src = sources
      .iter()
      .filter_map(|s| s.parent())
      .map(|p| p.join("vendor"))
      .find(|v| v.exists());
    if let Some(src) = vendor_src {
      let tmp = cache_vendor.with_extension("placing");
      let _ = std::fs::remove_dir_all(&tmp);
      let _ = std::fs::create_dir_all(&cache_bundle);
      match copy_dir_all(&src, &tmp).and_then(|()| std::fs::rename(&tmp, &cache_vendor)) {
        Ok(()) => log::info!("placed vendored sources {} -> {}", src.display(), cache_vendor.display()),
        Err(e) => {
          log::warn!("vendor placement failed ({e}); offline deps may be unavailable");
          let _ = std::fs::remove_dir_all(&tmp);
        }
      }
    }
  }

  // 3) Once the pack's own cache holds both the toolchain and its vendored sources, the legacy shared cache
  //    (`<app data>/<bundle_dir>`) has served its purpose as a migration source. It was never removed, so a
  //    Mac carried a second 1 GB copy of the Rust toolchain indefinitely (found 2026-10-12).
  if let Ok(data) = app.path().app_data_dir() {
    remove_migrated_legacy_cache(&data.join(&bundle_dir), &cache_bundle, &cache_root.join("bin").join(&bin_name));
  }
}

/// Removes the legacy shared toolchain cache once its contents live in the pack's own cache: only when the
/// legacy directory is a different directory from the new cache, and the new cache has both a runnable binary
/// and its vendored sources. Anything less, and the legacy copy stays as the fallback it was.
pub fn remove_migrated_legacy_cache(legacy: &std::path::Path, cache_bundle: &std::path::Path, cached_bin: &std::path::Path) {
  if legacy == cache_bundle || !legacy.exists() || !cached_bin.exists() || !cache_bundle.join("vendor").exists() {
    return;
  }
  match std::fs::remove_dir_all(legacy) {
    Ok(()) => log::info!("removed the migrated legacy toolchain cache {}", legacy.display()),
    Err(e) => log::warn!("could not remove the legacy toolchain cache {} ({e})", legacy.display()),
  }
}

/// Locate a toolchain's binary, generically. First ensures the pack's bundled toolchain is placed in
/// the writable per-user cache (a packaged app's only runnable home), then searches that cache, the
/// content-addressed resource cache, the dev/resource `bundle_dir/<triple>/bin/<binary>` layout, and
/// finally the host binary on `PATH`. Returns `(binary, Some(root))` when bundled, else
/// `(host_binary, None)`.
/// A `fulfill: host` toolchain ships no `bin/<binary>` (it runs the machine's own interpreter), but
/// may bundle support files its `run` spec reaches through `${root}` — PrismPath's python
/// `site-packages/prismpath`. `resolve_toolchain_root` can only find a root by a bundled binary or a
/// declared `bundle_dir`, so such a toolchain resolves to no root, `${root}` never substitutes, and
/// `PYTHONPATH` is never set — the CLI then runs on bare host python and reports "No module named
/// prismpath". Resolve the root here as the first search dir under which the spec's OWN
/// `${root}`-relative read-only binds all exist, so `${root}` points at the real bundle rather than
/// any directory that merely happens to be there.
pub fn resolve_host_bundle_root(
  roots: &[std::path::PathBuf],
  spec: &toolchain::Toolchain,
) -> Option<std::path::PathBuf> {
  let binds: Vec<&String> = spec
    .run
    .as_ref()
    .map(|r| r.ro_binds.iter().collect())
    .unwrap_or_default();
  // The same rule the runner mounts by (`ro_bind_allowed`), so a bind the runner would refuse can
  // never steer which directory becomes `${root}`.
  let rooted: Vec<&&String> = binds
    .iter()
    .filter(|b| b.starts_with("${root}") && super::toolchain::ro_bind_allowed(b))
    .collect();
  if rooted.is_empty() {
    return None;
  }
  for root in roots {
    if !root.is_dir() {
      continue;
    }
    let vendor = vendor_beside(Some(root));
    let all_exist = rooted.iter().all(|b| {
      resolve_placeholders(b, Some(root), vendor.as_deref(), root)
        .map(|p| std::path::Path::new(&p).exists())
        .unwrap_or(false)
    });
    if all_exist {
      return Some(root.clone());
    }
  }
  None
}

pub fn resolve_bundled_toolchain_program(
  app: &tauri::AppHandle,
  spec: &toolchain::Toolchain,
  program_override: Option<&str>,
) -> (std::path::PathBuf, Option<std::path::PathBuf>) {
  let binary = program_override
    .map(String::from)
    .or_else(|| spec.binary.clone())
    .unwrap_or_else(|| "cargo".into());
  ensure_toolchain_cached(app, spec, &binary);
  let roots = toolchain_search_roots(app, spec);
  let scoped = pack_scoped_toolchain_roots(app);
  let allow_host = spec.fulfill.as_deref() == Some("host");
  let (bin, mut root) =
    resolve_toolchain_root_scoped(&roots, &scoped, &binary, spec.bundle_dir.is_some(), allow_host);
  if root.is_none() {
    root = resolve_host_bundle_root(&roots, spec);
  }
  let root = root.and_then(|r| std::fs::canonicalize(&r).ok().or(Some(r)));
  // Absolute, or `${root}`-derived env (PYTHONPATH, binds) resolves against the process CWD — the
  // workspace — and vanishes. The dev checkout's toolchain root is a relative path, so this matters.
  (bin, root)
}

pub fn resolve_bundled_toolchain(
  app: &tauri::AppHandle,
  spec: &toolchain::Toolchain,
) -> (std::path::PathBuf, Option<std::path::PathBuf>) {
  resolve_bundled_toolchain_program(app, spec, None)
}
