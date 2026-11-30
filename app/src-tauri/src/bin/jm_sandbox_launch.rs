//! macOS sandbox launcher for Journeyman debugging sessions.
//!
//! Applies an SBPL profile string to itself using libsystem_sandbox's `sandbox_init`,
//! then execs the target binary which inherits the sandbox confinement.

// Not in the Mac App Store flavor: it exists for the debugger, which that flavor leaves out, and
// `sandbox_init` cannot nest inside the App Sandbox anyway.
#[cfg(all(target_os = "macos", not(feature = "app-store")))]
fn main() {
  use std::env;
  use std::ffi::CString;
  use std::os::unix::process::CommandExt;
  use std::process::Command;

  extern "C" {
    fn sandbox_init(
      profile: *const std::os::raw::c_char,
      flags: u64,
      errorbuf: *mut *mut std::os::raw::c_char,
    ) -> std::os::raw::c_int;
    fn sandbox_free_error(errorbuf: *mut std::os::raw::c_char);
  }

  let args: Vec<String> = env::args().collect();
  if args.len() < 4 {
    eprintln!("Usage: {} <sbpl_profile> -- <target_program> [args...]", args[0]);
    std::process::exit(1);
  }

  let profile_str = &args[1];
  let sep_idx = match args.iter().position(|a| a == "--") {
    Some(idx) if idx >= 2 => idx,
    _ => {
      eprintln!("Error: missing '--' separator between SBPL profile and target program");
      std::process::exit(1);
    }
  };

  let target = &args[sep_idx + 1];
  let target_args = &args[sep_idx + 2..];

  let c_profile = match CString::new(profile_str.as_bytes()) {
    Ok(c) => c,
    Err(e) => {
      eprintln!("Invalid profile CString: {}", e);
      std::process::exit(1);
    }
  };

  let mut err_ptr: *mut std::os::raw::c_char = std::ptr::null_mut();
  // SAFETY: the profile is a NUL-terminated string that lives to the end of main; flags 0 means "the string is the
  // profile itself". sandbox_init writes `err_ptr` only on failure, with a string we must free with sandbox_free_error.
  let ret = unsafe { sandbox_init(c_profile.as_ptr(), 0, &mut err_ptr) };
  if ret != 0 {
    let err_msg = if !err_ptr.is_null() {
      // SAFETY: on failure `err_ptr` is a NUL-terminated C string owned by the sandbox library; it is copied out
      // first, then freed exactly once, and not used after.
      let s = unsafe { std::ffi::CStr::from_ptr(err_ptr).to_string_lossy().into_owned() };
      unsafe { sandbox_free_error(err_ptr) };
      s
    } else {
      "unknown error".to_string()
    };
    eprintln!("sandbox_init failed: {}", err_msg);
    std::process::exit(1);
  }

  let mut cmd = Command::new(target);
  cmd.args(target_args);
  let err = cmd.exec();
  eprintln!("exec failed: {}", err);
  std::process::exit(1);
}

#[cfg(not(target_os = "macos"))]
fn main() {
  eprintln!("jm_sandbox_launch is only supported on macOS");
  std::process::exit(1);
}

#[cfg(all(target_os = "macos", feature = "app-store"))]
fn main() {
  eprintln!("jm_sandbox_launch is not part of the Mac App Store build");
  std::process::exit(1);
}
