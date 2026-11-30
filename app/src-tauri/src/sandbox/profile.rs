//! Per-host sandbox profile — what confinement THIS machine can actually provide, resolved once
//! and reportable.
//!
//! WHY THIS EXISTS. Everything about the sandbox was previously decided inline at the moment of
//! use: `find_bwrap()` here, a `cfg!(target_os)` there, a syscall table somewhere else. That works
//! until you have to answer two questions the product genuinely needs answered:
//!
//!   * **"What is protecting this learner's machine right now?"** — support, and the honesty of
//!     any claim made in `SANDBOX.md`, both depend on it. A posture assembled from three
//!     independent branches can only be described by reading the code.
//!   * **"Why is confinement degraded here?"** — "bwrap missing" and "no syscall table for this
//!     CPU" are different problems with different fixes, and a single `LimitsOnly` cannot say
//!     which. The profile records the REASON, not just the level.
//!
//! This is the same defect class as Journeyman's capability tiering, which shipped for a while
//! resolving nothing because three sources of truth disagreed and the weakest one won by default.
//! A profile that is computed in one place, tested, and printable is how that stops recurring.
//!
//! WHAT IT DOES NOT DO. It does not lower confinement based on what a host prefers. There is no
//! "disable seccomp" switch and no profile input that weakens a layer — the profile DESCRIBES what
//! is available and the sandbox applies everything available. Host-tunable safety is how a
//! sandbox ends up switched off on the machines that needed it most.

use std::path::{Path, PathBuf};

use super::sandbox::IsolationLevel;

/// Why a layer is or is not active. Reported per layer, in words a support ticket can carry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LayerState {
    Active(String),
    Unavailable(String),
}

impl LayerState {
    pub fn is_active(&self) -> bool {
        matches!(self, LayerState::Active(_))
    }
    pub fn describe(&self) -> &str {
        match self {
            LayerState::Active(s) | LayerState::Unavailable(s) => s,
        }
    }
}

/// The resolved confinement posture of this machine.
#[derive(Debug, Clone)]
pub struct SandboxProfile {
    /// Layer 1 — always on: it is `setrlimit` plus a wall clock, which need nothing from the host.
    pub limits: LayerState,
    /// Layer 2 — bubblewrap namespaces.
    pub namespaces: LayerState,
    /// Layer 3 — seccomp syscall filter.
    pub syscall_filter: LayerState,
    /// Read-only paths this host must bind into the sandbox (the bundled toolchain, mainly).
    pub extra_ro_paths: Vec<PathBuf>,
    /// The bwrap binary, when there is one.
    pub bwrap: Option<PathBuf>,
}

fn detect_limits_layer() -> LayerState {
    LayerState::Active(if cfg!(windows) {
        // No rlimits on Windows. Memory/CPU/process limits come from the Job Object, which
        // exists only inside the cage; report the timeout as the sole always-on limit.
        "wall-clock timeout (Windows: no rlimits; Job Object limits apply only inside the cage)".into()
    } else {
        "rlimits (address space, CPU, file size) + wall-clock timeout".into()
    })
}

fn detect_bwrap_namespaces(bwrap: &Option<PathBuf>) -> LayerState {
    match (bwrap, cfg!(target_os = "linux")) {
        (Some(p), true) => LayerState::Active(format!(
            "bubblewrap at {} — read-only root, workspace-only writes, no network",
            p.display()
        )),
        (_, false) => LayerState::Unavailable(
            "not Linux or macOS — no OS sandbox; see SANDBOX.md for the platform plan".into(),
        ),
        (None, true) => LayerState::Unavailable(super::sandbox::bwrap_problem().unwrap_or_else(|| {
            "bubblewrap not on PATH — install it (Debian/Ubuntu: `apt install bubblewrap`) \
             to restore namespace isolation"
                .into()
        })),
    }
}

fn detect_landlock_namespaces() -> LayerState {
    #[cfg(target_os = "linux")]
    {
        let abi = super::landlock::abi_version();
        if abi >= 1 {
            LayerState::Active(format!(
                "Landlock ABI {abi} — workspace-only writes, ro allowlist, no network (no PID namespace)"
            ))
        } else {
            LayerState::Unavailable(
                "Landlock LSM unavailable on this kernel (< 5.13 or disabled)".into(),
            )
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        LayerState::Unavailable("not Linux".into())
    }
}

fn detect_namespaces_layer(force_bwrap: bool, bwrap: &Option<PathBuf>) -> LayerState {
    if cfg!(windows) {
        // Windows: the cage (wincage.exe beside the app) IS the OS-sandbox layer — AppContainer
        // confinement + Job Object limits. A different mechanism again: the wording never claims
        // a namespace, a read-only root, or a syscall filter.
        match super::sandbox::find_wincage() {
            Some(p) => LayerState::Active(format!(
                "wincage at {} — AppContainer: no network, workspace-only writes; Job Object: memory/CPU/process limits",
                p.display()
            )),
            None => LayerState::Unavailable(
                "no wincage.exe beside the app binary (a workspace `cargo build` produces it) — Windows falls back to timeout-only".into(),
            ),
        }
    } else if crate::flavor::APP_SANDBOXED {
        // The Mac App Store flavor: no per-run cage, the app's own App Sandbox, inherited.
        LayerState::Active(
            "macOS App Sandbox, inherited from Journeyman — writes only in the app's container and \
             the workspace folder you chose; network as the app's entitlements allow (client and \
             server), not loopback-only; sandbox-exec cannot nest inside it"
                .into(),
        )
    } else if cfg!(target_os = "macos") {
        // macOS confinement is a DIFFERENT mechanism (sandbox-exec: no network, workspace-only
        // writes; no mount namespace, no read-only root). Reported in the same "namespaces" slot
        // because it is the OS-sandbox layer, but the wording never claims bwrap's guarantees.
        match super::sandbox::find_sandbox_exec() {
            Some(p) => LayerState::Active(format!(
                "sandbox-exec at {} — no network, workspace-only writes",
                p.display()
            )),
            None => LayerState::Unavailable(
                "sandbox-exec not found at /usr/bin — macOS confinement unavailable".into(),
            ),
        }
    } else if force_bwrap {
        detect_bwrap_namespaces(bwrap)
    } else {
        detect_landlock_namespaces()
    }
}

fn detect_syscall_filter_layer(force_bwrap: bool, bwrap: &Option<PathBuf>) -> LayerState {
    // The filter is only meaningful when something installs it (bwrap or Landlock pre_exec).
    #[cfg(target_os = "linux")]
    {
        let active = if force_bwrap {
            bwrap.is_some()
        } else {
            super::landlock::abi_version() >= 1
        };
        match (super::seccomp::filter_program(), active) {
            (Some(prog), true) if force_bwrap => LayerState::Active(format!(
                "seccomp-BPF deny-list, {} instructions",
                prog.len() / 8
            )),
            (Some(prog), true) => LayerState::Active(format!(
                "seccomp-BPF deny-list, {} instructions; {}",
                prog.len() / 8,
                supervisor_summary()
            )),
            (Some(_), false) => LayerState::Unavailable(
                "a filter exists but no active OS sandbox is available to install it"
                    .into(),
            ),
            (None, _) => LayerState::Unavailable(format!(
                "no syscall table for {} — syscall numbers are architecture-specific, so \
                 a filter cannot be built without one",
                std::env::consts::ARCH
            )),
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (force_bwrap, bwrap);
        LayerState::Unavailable("seccomp is Linux-only; see SANDBOX.md".into())
    }
}

/// What the user-notification supervisor (`supervise.rs`) decides on this host, for the Landlock path.
#[cfg(target_os = "linux")]
fn supervisor_summary() -> String {
    let signals = if super::landlock::abi_version() < 6 {
        "signals reach only the run's own processes"
    } else {
        "signals scoped by Landlock"
    };
    if super::supervise::memory_access_available() {
        format!("supervisor: {signals}, chmod only inside the workspace, servers on loopback only")
    } else {
        format!(
            "supervisor: {signals}; chmod and binds NOT supervised (this host forbids reading the run's memory, \
             Yama ptrace_scope >= 2)"
        )
    }
}

fn resolve_extra_ro_paths(toolchain_root: Option<&Path>) -> Vec<PathBuf> {
    let mut extra_ro_paths = Vec::new();
    if let Some(root) = toolchain_root {
        let canon_root = std::fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf());
        if canon_root.exists() {
            extra_ro_paths.push(canon_root);
        }
        if let Some(p) = root.parent() {
            let v = [Some(p.join("vendor")), p.parent().map(|x| x.join("vendor"))].into_iter().flatten().find(|v| v.exists());
            if let Some(vendor) = v {
                let canon_vendor = std::fs::canonicalize(&vendor).unwrap_or(vendor);
                if canon_vendor.exists() { extra_ro_paths.push(canon_vendor); }
            }
        }
        let site_packages = root.join("site-packages");
        if site_packages.exists() {
            extra_ro_paths.push(std::fs::canonicalize(&site_packages).unwrap_or(site_packages));
        }
    }
    extra_ro_paths
}

impl SandboxProfile {
    /// Resolve the profile for this host. `toolchain_root` is the bundled toolchain, when present.
    pub fn detect(toolchain_root: Option<&Path>) -> SandboxProfile {
        let limits = detect_limits_layer();
        // The bubblewrap path is the one `sandbox::linux_backend` chooses (asked for, or the kernel has no Landlock).
        #[cfg(target_os = "linux")]
        let bwrap = match super::sandbox::linux_backend() {
            super::sandbox::LinuxBackend::Bwrap(path) => Some(path),
            _ => None,
        };
        #[cfg(not(target_os = "linux"))]
        let bwrap: Option<PathBuf> = None;
        let force_bwrap = bwrap.is_some();

        let namespaces = detect_namespaces_layer(force_bwrap, &bwrap);
        let syscall_filter = detect_syscall_filter_layer(force_bwrap, &bwrap);
        let extra_ro_paths = resolve_extra_ro_paths(toolchain_root);

        SandboxProfile { limits, namespaces, syscall_filter, extra_ro_paths, bwrap }
    }

    /// The level this profile amounts to — the same vocabulary `sandbox_status()` reports.
    pub fn level(&self) -> IsolationLevel {
        if cfg!(windows) {
            return if self.namespaces.is_active() {
                IsolationLevel::Contained
            } else {
                IsolationLevel::LimitsOnly
            };
        }
        if crate::flavor::APP_SANDBOXED {
            return IsolationLevel::AppSandbox;
        }
        if cfg!(target_os = "macos") {
            return if self.namespaces.is_active() {
                IsolationLevel::Sandboxed
            } else {
                IsolationLevel::LimitsOnly
            };
        }
        #[cfg(target_os = "linux")]
        let level = match super::sandbox::linux_backend() {
            super::sandbox::LinuxBackend::Bwrap(_) => match (self.namespaces.is_active(), self.syscall_filter.is_active()) {
                (true, true) => IsolationLevel::Filtered,
                (true, false) => IsolationLevel::Namespaced,
                (false, _) => IsolationLevel::Unavailable,
            },
            super::sandbox::LinuxBackend::Landlock { abi } => {
                IsolationLevel::Landlocked { abi, seccomp: self.syscall_filter.is_active() }
            }
            super::sandbox::LinuxBackend::Refused(_) => IsolationLevel::Unavailable,
        };
        #[cfg(not(target_os = "linux"))]
        let level = IsolationLevel::LimitsOnly;
        level
    }

    /// A human-readable report — for diagnostics, support, and the probe example.
    ///
    /// Every line says whether a layer is on AND why, because "seccomp: off" without a reason
    /// generates a support round-trip that the reason would have prevented.
    pub fn report(&self) -> String {
        let line = |name: &str, st: &LayerState| {
            format!("  {:<16} {} — {}\n", name, if st.is_active() { "ON " } else { "OFF" }, st.describe())
        };
        let mut out = format!("sandbox profile: {}\n", self.level().as_str());
        out.push_str(&line("limits", &self.limits));
        out.push_str(&line("namespaces", &self.namespaces));
        out.push_str(&line("syscall filter", &self.syscall_filter));
        if self.extra_ro_paths.is_empty() {
            out.push_str("  read-only binds  (none — using a system toolchain)\n");
        } else {
            for p in &self.extra_ro_paths {
                out.push_str(&format!("  read-only bind   {}\n", p.display()));
            }
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_agrees_with_sandbox_status() {
        // Two ways of answering "what confinement is active" must not disagree — the whole point
        // of a single resolution point is that there is no second opinion.
        let profile = SandboxProfile::detect(None);
        assert_eq!(profile.level(), crate::sandbox::sandbox_status());
    }

    #[test]
    fn every_layer_carries_a_reason() {
        let profile = SandboxProfile::detect(None);
        for st in [&profile.limits, &profile.namespaces, &profile.syscall_filter] {
            assert!(
                st.describe().len() > 20,
                "a layer's state must explain itself; got {:?}",
                st.describe()
            );
        }
    }

    #[test]
    fn limits_are_unconditional() {
        // Layer 1 needs nothing from the host, so no profile may report it off — that would mean
        // claiming a run can happen with no confinement at all.
        assert!(SandboxProfile::detect(None).limits.is_active());
    }

    #[test]
    fn a_missing_toolchain_is_not_bound() {
        let profile = SandboxProfile::detect(Some(Path::new("/nonexistent/toolchain")));
        assert!(
            profile.extra_ro_paths.is_empty(),
            "binding a path that does not exist would make bwrap fail to start"
        );
    }

    #[test]
    fn report_names_every_layer() {
        let text = SandboxProfile::detect(None).report();
        for expected in ["limits", "namespaces", "syscall filter", "sandbox profile:"] {
            assert!(text.contains(expected), "report is missing {expected}:\n{text}");
        }
    }

    #[test]
    fn filter_is_never_claimed_without_namespaces() {
        // bwrap installs the filter, so "filtered but not namespaced" is not a reachable posture.
        // Asserted because the level mapping is where such a contradiction would hide.
        let profile = SandboxProfile::detect(None);
        if profile.level() == IsolationLevel::Filtered {
            assert!(profile.namespaces.is_active());
        }
    }
}
