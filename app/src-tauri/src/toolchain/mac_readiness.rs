//! Checks and installs Apple Command Line Tools for macOS compatibility.

use crate::MacReadiness;

pub fn check_mac_readiness_with_probes<F1, F2>(is_macos: bool, check_xcode: F1, check_xcrun: F2) -> MacReadiness
where
  F1: FnOnce() -> bool,
  F2: FnOnce() -> bool,
{
  check_mac_readiness_for_flavor(is_macos, crate::flavor::STORE_BUILD, check_xcode, check_xcrun)
}

/// The readiness decision for either flavor. The two probes are the same question asked two ways
/// (is a linker there, is an SDK there); only the wording of the answer differs: the direct build
/// offers a button that runs Apple's installer, the store build cannot run it (it lives behind the
/// `/usr/bin` shims the App Sandbox refuses) and says how to run it by hand instead.
pub fn check_mac_readiness_for_flavor<F1, F2>(
  is_macos: bool,
  store_build: bool,
  check_linker: F1,
  check_sdk: F2,
) -> MacReadiness
where
  F1: FnOnce() -> bool,
  F2: FnOnce() -> bool,
{
  if !is_macos {
    return MacReadiness { ready: true, missing_reason: None };
  }
  let linker_ok = check_linker();
  let sdk_ok = check_sdk();
  if linker_ok && sdk_ok {
    return MacReadiness { ready: true, missing_reason: None };
  }
  let reason = if store_build {
    STORE_CLT_INSTRUCTION
  } else {
    "Apple's Command Line Tools (linker 'ld' and macOS SDK) are missing. \
     Apple does not allow apps to bundle these tools, but they are required to compile Rust code and run the debugger."
  };
  MacReadiness { ready: false, missing_reason: Some(reason.into()) }
}

/// What the store build says when the Command Line Tools are missing. It cannot start Apple's
/// installer itself, so it says exactly how to start it.
pub const STORE_CLT_INSTRUCTION: &str =
  "Apple's Command Line Tools are missing. Journeyman needs their linker and macOS SDK to compile \
   Rust code, and Apple does not allow apps to include them. To install them: open the Terminal app, \
   run `xcode-select --install`, and follow the installer. Then quit and reopen Journeyman.";

pub fn check_mac_readiness_impl() -> MacReadiness {
  if crate::flavor::APP_SANDBOXED {
    // Inside the App Sandbox `xcrun` refuses to run, so `xcrun --find ld` would report the tools
    // missing even when they are installed. Probe the files the store build actually uses.
    return check_mac_readiness_for_flavor(
      true,
      true,
      || crate::flavor::clt_clang().is_file(),
      || crate::flavor::clt_sdk().is_dir(),
    );
  }
  check_mac_readiness_with_probes(
    cfg!(target_os = "macos"),
    || {
      std::process::Command::new("xcode-select")
        .arg("-p")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
    },
    || {
      std::process::Command::new("xcrun")
        .args(["--find", "ld"])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
    },
  )
}

#[tauri::command]
pub(crate) fn check_mac_readiness() -> MacReadiness {
  check_mac_readiness_impl()
}

/// Start Apple's Command Line Tools installer. Not in the store build (see `STORE_CLT_INSTRUCTION`).
#[cfg(not(feature = "app-store"))]
#[tauri::command]
pub(crate) fn install_mac_clt() -> Result<(), String> {
  // The installer downloads the tools from Apple.
  crate::offline::refuse_if_offline(crate::offline::Purpose::Download)?;
  if cfg!(target_os = "macos") {
    let mut child = std::process::Command::new("xcode-select")
      .arg("--install")
      .spawn()
      .map_err(|e| format!("Failed to launch xcode-select --install: {e}"))?;
    std::thread::spawn(move || child.wait()); // reaped when it exits: no zombie per click
  }
  Ok(())
}
