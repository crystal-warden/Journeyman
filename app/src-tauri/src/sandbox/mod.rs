pub mod bwrap;
#[cfg(target_os = "linux")]
pub mod cgroup;
pub mod disk;
pub mod landlock;
pub mod lifetime;
pub mod macos;
pub mod net_filters;
pub mod process;
pub mod profile;
#[allow(clippy::module_inception)] // module path preserved for existing callers
pub mod sandbox;
#[cfg(target_os = "linux")]
pub mod seccomp;
#[cfg(target_os = "linux")]
pub mod supervise;

#[cfg(test)]
mod containment_tests;
#[cfg(all(test, target_os = "linux"))]
mod inbound_tests;
#[cfg(test)]
mod landlock_tests;
#[cfg(test)]
mod process_tests;
#[cfg(test)]
mod sandbox_tests;
#[cfg(target_os = "linux")]
#[cfg(test)]
mod seccomp_tests;

pub use bwrap::{bwrap_problem, build_bwrap_args, build_bwrap_args_in, find_bwrap, BUNDLED_BWRAP};
pub use disk::{DiskGuard, Reclaimed};
pub use macos::{find_sandbox_exec, macos_sandbox_profile};
pub use process::{apply_unix_rlimits, run_at_background_priority, run_sandboxed_command, run_sandboxed_command_stoppable, run_sandboxed_command_with, stop_batch, BACKGROUND_NICE};
pub use net_filters::*;
pub use profile::*;
pub use sandbox::{
    find_wincage, sandbox_status, wrap_host_mode_command_in, wrap_sandboxed_command, wrap_sandboxed_command_in,
    wrap_with_bwrap, wrap_with_bwrap_in, IsolationLevel, ResourceLimits, LOOPBACK_PORTS,
};

#[cfg(target_os = "linux")]
pub use landlock::abi_version;
#[cfg(target_os = "linux")]
pub use sandbox::{linux_backend, LinuxBackend};

// Test-only: when set on the current thread, the Landlock path routes signals to the supervisor as below ABI 6 even on a
// newer kernel, and `landlock::create_ruleset` omits Landlock's OWN signal scope — so a test on an ABI-6+ host exercises
// the seccomp path in isolation (otherwise Landlock would refuse the same signals, proving nothing about the fallback
// most machines at launch actually run under). It never exists in a release build.
#[cfg(all(target_os = "linux", test))]
thread_local! {
    pub(crate) static FORCE_SIGNAL_GUARD: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}
#[cfg(all(target_os = "linux", test))]
pub(crate) fn force_signal_guard() -> bool {
    FORCE_SIGNAL_GUARD.with(|c| c.get())
}
#[cfg(all(target_os = "linux", not(test)))]
pub(crate) fn force_signal_guard() -> bool {
    false
}
