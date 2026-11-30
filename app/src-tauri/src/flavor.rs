//! Which build of Journeyman this is: the direct desktop build or the Mac App Store build.
//!
//! The flavor is a Cargo feature (`app-store`), decided at compile time, never a runtime setting.
//! A runtime switch would leave the commands the store build may not contain (Gumroad licensing,
//! the debugger, `xcode-select --install`, the QA bridge) inside the binary Apple reviews, merely
//! unreachable. The `cfg` gates in `lib.rs` remove them from the command surface instead, and these
//! constants let ordinary code ask the same question without a `cfg` of its own.

/// This is the Mac App Store flavor. True on every OS when the feature is on, so the store
/// command surface can be checked on Linux (`cargo check --features app-store`).
pub const STORE_BUILD: bool = cfg!(feature = "app-store");

/// This build has the updater (`updater.rs`). The release build does not, so the menu has no Check for Updates and the
/// webview is told the same through the capabilities.
pub const UPDATER: bool = cfg!(feature = "updater");

/// This build has the paid pack code (the Cargo feature `paid-packs`). The release build does not, so it has no
/// activation or purchase commands and no pack is locked, and the webview is told the same through the capabilities.
pub const PAID_PACKS: bool = cfg!(feature = "paid-packs");

/// This build runs under Apple's App Sandbox: the store flavor, on macOS. Only here do the
/// sandbox-specific behaviors apply (no `sandbox-exec`, the Command Line Tools' clang named
/// directly, a workspace in a folder the learner chose).
pub const APP_SANDBOXED: bool = cfg!(all(feature = "app-store", target_os = "macos"));

/// What this binary was compiled with, as one string the release gate reads out of the built binary
/// (the release gate). It is logged at startup, which keeps it in every build. The gate
/// refuses a release whose stamp says `qa-bridge=true`, whatever the build command claimed.
pub const BUILD_STAMP: &str = concat!(
  "journeyman-build-stamp/1 app-store=",
  cfg!(feature = "app-store"),
  " qa-bridge=",
  cfg!(feature = "qa-bridge"),
  " prismpath=",
  cfg!(feature = "prismpath"),
  " updater=",
  cfg!(feature = "updater"),
  " paid-packs=",
  cfg!(feature = "paid-packs"),
  // A debug build unlocks every pack, falls back to a developer's own pack-signing key and honours the tier knobs, so
  // the gate also refuses a binary whose stamp says `debug-assertions=true`.
  " debug-assertions=",
  cfg!(debug_assertions),
  ";"
);

/// The Command Line Tools' install location. Inside the App Sandbox the `/usr/bin` shims
/// (`cc`, `python3`, `xcrun`) refuse to run ("xcrun: error: cannot be used within an App
/// Sandbox"), so the store flavor names these files directly instead of going through them.
pub const CLT_ROOT: &str = "/Library/Developer/CommandLineTools";

/// The Command Line Tools' clang, used as the linker in the store flavor.
pub fn clt_clang() -> std::path::PathBuf {
  std::path::Path::new(CLT_ROOT).join("usr/bin/clang")
}

/// The macOS SDK the Command Line Tools install (`SDKROOT` in the store flavor).
pub fn clt_sdk() -> std::path::PathBuf {
  std::path::Path::new(CLT_ROOT).join("SDKs/MacOSX.sdk")
}

/// The Command Line Tools' python3, the one an App Sandbox child can run.
pub fn clt_python3() -> std::path::PathBuf {
  std::path::Path::new(CLT_ROOT).join("usr/bin/python3")
}

/// The toolchain environment a run needs inside the App Sandbox, given where the Command Line Tools
/// live. Measured on the target Mac: rustc's default linker `cc` is an `xcrun` shim and refuses to
/// run sandboxed, but the Command Line Tools' clang, named directly with `SDKROOT` set, links. Both
/// Apple targets get the linker so a cross-arch `--target` build links too. `CC`/`CXX`/`AR` point
/// build scripts (the `cc` crate) at the same tools for the same reason; those three are not yet
/// measured under the sandbox. `rust-lld` would avoid clang but needs an
/// unstable flag, so it is not used.
pub fn app_sandbox_toolchain_env(clt_root: &std::path::Path) -> Vec<(String, String)> {
  let bin = clt_root.join("usr/bin");
  let s = |p: std::path::PathBuf| p.to_string_lossy().into_owned();
  vec![
    ("CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER".into(), s(bin.join("clang"))),
    ("CARGO_TARGET_X86_64_APPLE_DARWIN_LINKER".into(), s(bin.join("clang"))),
    ("SDKROOT".into(), s(clt_root.join("SDKs/MacOSX.sdk"))),
    ("CC".into(), s(bin.join("clang"))),
    ("CXX".into(), s(bin.join("clang++"))),
    ("AR".into(), s(bin.join("ar"))),
  ]
}

/// Directories to put on a sandboxed run's `PATH` ahead of the inherited one, after the toolchain's
/// own `bin`: the Command Line Tools' `usr/bin`, so a learner's `python3` (or a build script's `cc`)
/// finds the real tool rather than the `/usr/bin` shim the App Sandbox refuses. Empty outside the
/// sandboxed build.
pub fn sandboxed_path_dirs() -> Vec<std::path::PathBuf> {
  if APP_SANDBOXED {
    vec![std::path::Path::new(CLT_ROOT).join("usr/bin")]
  } else {
    Vec::new()
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_sandboxed_toolchain_env_names_the_clt_clang_and_sdk() {
    let env = app_sandbox_toolchain_env(std::path::Path::new(CLT_ROOT));
    // Compared with `/` throughout: Path::join writes `\` between components on Windows.
    let slashed = |s: &str| s.replace('\\', "/");
    let get = |k: &str| env.iter().find(|(key, _)| key == k).map(|(_, v)| slashed(v));
    let clang = "/Library/Developer/CommandLineTools/usr/bin/clang".to_string();
    assert_eq!(get("CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER"), Some(clang.clone()));
    assert_eq!(get("CARGO_TARGET_X86_64_APPLE_DARWIN_LINKER"), Some(clang.clone()));
    assert_eq!(get("SDKROOT").as_deref(), Some("/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk"));
    assert_eq!(slashed(&clt_clang().to_string_lossy()), clang);
    assert_eq!(slashed(&clt_sdk().to_string_lossy()), "/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk");
    // Never a shim under /usr/bin, and never rust-lld (it needs an unstable flag).
    assert!(env.iter().all(|(_, v)| !v.starts_with("/usr/bin") && !v.contains("lld")));
  }

  /// The release gate reads these two tokens out of the built binary (the release gate).
  #[test]
  fn the_stamp_names_the_bridge_and_the_profile_the_gate_checks() {
    assert!(BUILD_STAMP.contains(&format!(" qa-bridge={} ", cfg!(feature = "qa-bridge"))), "{BUILD_STAMP}");
    assert!(BUILD_STAMP.ends_with(&format!(" debug-assertions={};", cfg!(debug_assertions))), "{BUILD_STAMP}");
  }

  /// The release gate refuses a binary whose stamp says `paid-packs=true` (the release gate).
  #[test]
  fn the_stamp_names_whether_the_build_has_paid_packs() {
    assert!(BUILD_STAMP.contains(&format!(" paid-packs={} ", cfg!(feature = "paid-packs"))), "{BUILD_STAMP}");
    assert_eq!(PAID_PACKS, cfg!(feature = "paid-packs"));
  }

  #[test]
  fn only_the_sandboxed_build_changes_path() {
    assert_eq!(sandboxed_path_dirs().is_empty(), !APP_SANDBOXED);
  }
}
