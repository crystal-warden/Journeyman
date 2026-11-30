//! The Microsoft C++ linker and libraries a Rust build on Windows needs, found by the app and handed to the cage.
//!
//! rustc finds `link.exe` by asking the machine where Visual Studio is installed (`vswhere`, the Setup Configuration
//! service, the registry). Every one of those answers comes from `%ProgramData%\Microsoft\VisualStudio\Packages\_Instances`,
//! which grants `Users` and `Everyone` but not `ALL APPLICATION PACKAGES`, so inside the AppContainer the install list is
//! empty and the build stops with "linker `link.exe` not found" (measured: `vswhere -all -products *` prints `[]` in the
//! cage and the install path outside it). The tools themselves, under `Program Files (x86)`, ARE readable by the
//! container. So the app, which is not confined, finds them once and names them in the run's environment (`PATH` for the
//! linker, `LIB` and `INCLUDE` for what it links against); the cage keeps its grants exactly as they were.

use std::path::{Path, PathBuf};

/// What the caged build needs from a Visual Studio / Build Tools install and the Windows SDK.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsvcTools {
  /// The folder holding `link.exe` (and the DLLs it loads beside it).
  pub bin: PathBuf,
  /// Import libraries: the MSVC runtime, the C runtime (`ucrt`) and the Windows API (`um`).
  pub lib: Vec<PathBuf>,
  /// Headers, for a build script that compiles C.
  pub include: Vec<PathBuf>,
}

/// The message a learner gets when a Rust build stops for want of a linker and none is installed.
pub const INSTALL_HINT: &str = "Rust on Windows needs Microsoft's C++ linker, and none was found on this computer. \
Install \"Build Tools for Visual Studio\" (free, from visualstudio.microsoft.com/downloads, under Tools for Visual Studio) \
and tick the \"Desktop development with C++\" workload, then run this again.";

impl MsvcTools {
  /// Directories for the front of `PATH`.
  pub fn path_dirs(&self) -> Vec<PathBuf> {
    vec![self.bin.clone()]
  }

  /// `LIB` and `INCLUDE`, which `link.exe` reads (rustc only sets them itself when it found the install by asking Windows).
  pub fn env(&self) -> Vec<(String, String)> {
    let join = |v: &[PathBuf]| v.iter().map(|p| p.to_string_lossy()).collect::<Vec<_>>().join(";");
    vec![("LIB".into(), join(&self.lib)), ("INCLUDE".into(), join(&self.include))]
  }
}

/// The numeric parts of a version folder name (`14.44.35207`, `10.0.26100.0`); a name that is not one sorts first.
fn version_key(name: &str) -> Vec<u32> {
  name.split('.').map(|p| p.parse().unwrap_or(0)).collect()
}

/// Subfolders of `dir` that satisfy `ok`, newest version first.
fn versions_newest_first(dir: &Path, ok: impl Fn(&Path) -> bool) -> Vec<PathBuf> {
  let mut found: Vec<PathBuf> = std::fs::read_dir(dir)
    .into_iter()
    .flatten()
    .flatten()
    .map(|e| e.path())
    .filter(|p| p.is_dir() && ok(p))
    .collect();
  found.sort_by_key(|p| std::cmp::Reverse(version_key(&p.file_name().unwrap_or_default().to_string_lossy())));
  found
}

/// Find the linker and libraries in one Visual Studio `install` (the folder `vswhere` calls `installationPath`) and the
/// Windows SDK under `kits` (`Windows Kits\10`), for a build that runs on `arch` (`x64` or `arm64`) and targets it.
/// Reads the folders only; nothing is run.
pub fn locate_in(install: &Path, kits: &Path, arch: &str) -> Option<MsvcTools> {
  let hosts: &[&str] = if arch == "arm64" { &["arm64", "x64"] } else { &["x64"] };
  let msvc = versions_newest_first(&install.join("VC/Tools/MSVC"), |_| true);
  let (tools, bin) = msvc.iter().find_map(|v| {
    hosts.iter().map(|h| v.join(format!("bin/Host{h}/{arch}"))).find(|b| b.join("link.exe").is_file()).map(|b| (v.clone(), b))
  })?;
  let mut lib = vec![tools.join("lib").join(arch)];
  let mut include = vec![tools.join("include")];
  // The newest SDK that has the Windows API libraries; a machine with only the MSVC half still gets a linker, and the
  // link then names the missing library itself.
  if let Some(sdk) = versions_newest_first(&kits.join("Lib"), |v| v.join("um").join(arch).is_dir()).into_iter().next() {
    let ver = sdk.file_name().unwrap_or_default().to_os_string();
    lib.extend(["ucrt", "um"].map(|d| sdk.join(d).join(arch)));
    include.extend(["ucrt", "um", "shared"].map(|d| kits.join("Include").join(&ver).join(d)));
  }
  Some(MsvcTools { bin, lib, include })
}

/// The tools of this machine. Once found they are kept for the run of the app; while none are found every run looks
/// again, so a learner who installs Build Tools as the message says only has to run the command again. `None` off
/// Windows.
pub fn host_tools() -> Option<&'static MsvcTools> {
  static TOOLS: std::sync::OnceLock<MsvcTools> = std::sync::OnceLock::new();
  if let Some(tools) = TOOLS.get() {
    return Some(tools);
  }
  let found = discover()?;
  Some(TOOLS.get_or_init(|| found))
}

#[cfg(not(windows))]
fn discover() -> Option<MsvcTools> {
  None
}

#[cfg(windows)]
fn discover() -> Option<MsvcTools> {
  use std::os::windows::process::CommandExt;
  let var = |k: &str| std::env::var_os(k).map(PathBuf::from);
  let pf86 = var("ProgramFiles(x86)").unwrap_or_else(|| PathBuf::from(r"C:\Program Files (x86)"));
  let arch = if cfg!(target_arch = "aarch64") { "arm64" } else { "x64" };
  let kits = pf86.join(r"Windows Kits\10");
  // Visual Studio's own locator first (`-products *` because Build Tools is not a "product" by default), then the
  // folders it installs into, for a machine where the installer's copy of vswhere is gone.
  let mut installs: Vec<PathBuf> = Vec::new();
  let vswhere = pf86.join(r"Microsoft Visual Studio\Installer\vswhere.exe");
  if vswhere.is_file() {
    let out = std::process::Command::new(&vswhere)
      .args(["-products", "*", "-sort", "-requires", "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"])
      .creation_flags(crate::sandbox::process::CREATE_NO_WINDOW)
      .stdin(std::process::Stdio::null())
      .output()
      .ok();
    if let Some(o) = out {
      installs.extend(String::from_utf8_lossy(&o.stdout).lines().map(str::trim).filter(|l| !l.is_empty()).map(PathBuf::from));
    }
  }
  for pf in [var("ProgramFiles"), Some(pf86.clone())].into_iter().flatten() {
    for year in versions_newest_first(&pf.join("Microsoft Visual Studio"), |_| true) {
      installs.extend(versions_newest_first(&year, |_| true));
    }
  }
  installs.iter().find_map(|i| locate_in(i, &kits, arch))
}

/// The learner-facing note to add to a failed Rust build's output when the cause is the missing linker and the machine
/// has none installed; `None` for any other failure.
pub fn missing_linker_note(stderr: &str, tools_found: bool) -> Option<String> {
  let linker_missing = stderr.contains("link.exe") && stderr.contains("not found");
  (linker_missing && !tools_found).then(|| format!("\n{INSTALL_HINT}\n"))
}
