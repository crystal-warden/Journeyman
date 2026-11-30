//! Bubblewrap namespace sandbox integration.

use std::path::{Path, PathBuf};

/// The name the app's own copy of bubblewrap ships under. Its AppArmor profile is scoped to this exact
/// path, the way Chrome scopes its sandbox helper, so the namespace permission Ubuntu requires is granted
/// to Journeyman's sandbox alone rather than to every program that runs the system's `/usr/bin/bwrap`.
pub const BUNDLED_BWRAP: &str = "journeyman-bwrap";

/// Where a bubblewrap binary might be, in order of preference: the app's bundled copy (beside the
/// executable, in its `bin/` resources in a dev build, or in the installed package's library directory),
/// then `bwrap` on PATH.
fn bwrap_candidates() -> Vec<PathBuf> {
  let mut out = Vec::new();
  if let Some(dir) = std::env::current_exe().ok().and_then(|e| e.parent().map(Path::to_path_buf)) {
    out.push(dir.join(BUNDLED_BWRAP));
    out.push(dir.join("bin").join(BUNDLED_BWRAP));
    out.push(dir.join("../lib/Journeyman/bin").join(BUNDLED_BWRAP));
  }
  if let Some(path) = std::env::var_os("PATH") {
    out.extend(std::env::split_paths(&path).map(|dir| dir.join("bwrap")));
  }
  out
}

/// Whether this bubblewrap can actually build the sandbox here. A binary that exists is not one that
/// works: stock Ubuntu 24.04 restricts unprivileged user namespaces through AppArmor, and bwrap then fails
/// at setup ("loopback: Failed RTM_NEWADDR: Operation not permitted"). Probed once with the same
/// namespaces every run uses.
fn bwrap_works(bwrap: &Path) -> Result<(), String> {
  let out = std::process::Command::new(bwrap)
    .args(["--unshare-all", "--die-with-parent", "--ro-bind", "/", "/", "true"])
    .stdin(std::process::Stdio::null())
    .output()
    .map_err(|e| e.to_string())?;
  if out.status.success() {
    return Ok(());
  }
  Err(String::from_utf8_lossy(&out.stderr).trim().to_string())
}

/// The probe's verdict, computed once per process: the first candidate that works, or why none did.
fn bwrap_probe() -> &'static (Option<PathBuf>, Option<String>) {
  static PROBE: std::sync::OnceLock<(Option<PathBuf>, Option<String>)> = std::sync::OnceLock::new();
  PROBE.get_or_init(|| {
    if !cfg!(target_os = "linux") {
      return (None, None);
    }
    let mut problem = None;
    for candidate in bwrap_candidates().into_iter().filter(|c| c.is_file()) {
      match bwrap_works(&candidate) {
        Ok(()) => return (Some(candidate), None),
        Err(err) if problem.is_none() => problem = Some(explain_bwrap_failure(&candidate, &err)),
        Err(_) => {}
      }
    }
    (None, problem)
  })
}

fn explain_bwrap_failure(bwrap: &Path, err: &str) -> String {
  let restricted = std::fs::read_to_string("/proc/sys/kernel/apparmor_restrict_unprivileged_userns")
    .map(|v| v.trim() == "1")
    .unwrap_or(false);
  if restricted {
    format!(
      "{} cannot create its sandbox: this system restricts user namespaces through AppArmor (Ubuntu's \
       default since 24.04). Allow user namespaces for this program with an AppArmor profile, or install a \
       bubblewrap your distribution already allows. ({err})",
      bwrap.display()
    )
  } else {
    format!("{} cannot create its sandbox here: {err}", bwrap.display())
  }
}

/// A bubblewrap that WORKS on this machine, preferring the app's bundled copy. `None` when none is
/// installed or none can build the sandbox, and then every layer reports `limits-only`, exactly as on a
/// machine without bubblewrap, rather than claiming namespaces it cannot create.
pub fn find_bwrap() -> Option<PathBuf> {
  bwrap_probe().0.clone()
}

/// Why a bubblewrap that is present cannot be used, for the sandbox report and the terminal. `None` when
/// it works, or when there is none to explain.
pub fn bwrap_problem() -> Option<String> {
  bwrap_probe().1.clone()
}

/// Build the bubblewrap argument list that confines a child to `workspace_dir`.
///
/// Mount ordering matters: `--ro-bind / /` must come first so the whole filesystem is read-only,
/// then the workspace is bound read-write *after* — later mounts layer over earlier ones. Getting
/// this order wrong either leaves the host writable or makes the workspace read-only (both caught
/// in testing).
///
/// Note on `/tmp`: we deliberately do **not** blanket-`--tmpfs /tmp`. Doing so made everything
/// under `/tmp` writable inside the sandbox, so code in a workspace located under `/tmp` (which is
/// where tests and some app-data layouts put it) could write to sibling paths outside its
/// workspace. The host was never affected — the writes landed in throwaway tmpfs — but "escaped
/// the workspace into a writable area" is exactly what this sandbox is supposed to prevent, and
/// the escape-detection suite failed on it. Instead, `/tmp` stays read-only like the rest of the
/// root and the workspace bind is the single writable mount.
///
/// `--unshare-all` includes a network namespace with no interfaces configured, which is what
/// actually enforces "no network" for compiled programs (`CARGO_NET_OFFLINE` only binds cargo).
/// The host folders a bubblewrap run must not see although they sit under the read-only root: the home directory
/// and the user's runtime folder, each only when it exists and is not `/` itself.
pub fn hidden_host_dirs() -> Vec<PathBuf> {
  let mut dirs = Vec::new();
  let home = std::env::var_os("HOME").map(PathBuf::from);
  // SAFETY: getuid takes nothing and cannot fail.
  #[cfg(unix)]
  let runtime = Some(PathBuf::from(format!("/run/user/{}", unsafe { libc::getuid() })));
  #[cfg(not(unix))]
  let runtime: Option<PathBuf> = None;
  for d in [home, runtime].into_iter().flatten() {
    if d.is_absolute() && d.parent().is_some() && d.is_dir() && !dirs.contains(&d) {
      dirs.push(d);
    }
  }
  dirs
}

pub fn build_bwrap_args(workspace_dir: &Path, extra_ro_paths: &[PathBuf]) -> Vec<String> {
  build_bwrap_args_in(workspace_dir, extra_ro_paths, None)
}

pub fn build_bwrap_args_in(workspace_dir: &Path, extra_ro_paths: &[PathBuf], work_dir: Option<&Path>) -> Vec<String> {
  let ws = workspace_dir.to_string_lossy().to_string();
  let chdir_path = work_dir.unwrap_or(workspace_dir).to_string_lossy().to_string();

  let mut args: Vec<String> = vec![
    // No network, PID/IPC/UTS/user namespaces of our own.
    "--unshare-all".into(),
    // If the app dies, the sandboxed child dies with it (no orphaned compiles).
    "--die-with-parent".into(),
    // Whole host visible but READ-ONLY: rustc needs system headers/libs to link.
    "--ro-bind".into(),
    "/".into(),
    "/".into(),
    // Kernel interfaces the toolchain expects.
    "--proc".into(),
    "/proc".into(),
    "--dev".into(),
    "/dev".into(),
  ];

  // The read-only root showed the run the user's whole home directory: SSH and cloud credentials, the app's data
  // folder with the ledger's signing keys, every other project. An empty tmpfs over it hides all of that; the
  // workspace and the toolchain, which usually live inside it, are bound back below (bubblewrap makes their mount
  // points), so the run sees exactly them and nothing else of the home directory. The user's runtime folder (the
  // session bus, the display and keyring sockets) is hidden the same way.
  for hidden in hidden_host_dirs() {
    args.push("--tmpfs".into());
    args.push(hidden.to_string_lossy().into_owned());
  }

  // Read-only extras (e.g. the bundled toolchain) must be re-bound if they'd be shadowed
  // by the tmpfs or live outside the ro-bind of `/`.
  for p in extra_ro_paths {
    if p.exists() {
      let s = p.to_string_lossy().to_string();
      args.push("--ro-bind".into());
      args.push(s.clone());
      args.push(s);
    }
  }

  // The ONLY writable location, bound last so it wins over the read-only root.
  args.push("--bind".into());
  args.push(ws.clone());
  args.push(ws);
  args.push("--chdir".into());
  args.push(chdir_path);

  args
}
