pub mod fetch;
pub mod mac_readiness;
pub mod msvc;
pub mod native_spec;
pub mod resolver;
#[allow(clippy::module_inception)] // module path preserved for existing callers
pub mod toolchain;

#[cfg(test)]
mod mac_readiness_tests;
#[cfg(test)]
mod msvc_tests;
#[cfg(test)]
mod native_spec_tests;
#[cfg(test)]
mod resolver_tests;
#[cfg(test)]
mod toolchain_tests;

pub use fetch::*;
pub use mac_readiness::*;
pub use native_spec::rust_toolchain_spec;
pub use resolver::{
    copy_dir_all, ensure_toolchain_cached, find_first_existing_dir, get_target_triple,
    pack_scoped_toolchain_roots, place_toolchain_into_cache, platform_bin_name, TOOLCHAIN_STAMP,
    resolve_bundled_cargo, resolve_bundled_toolchain, resolve_bundled_toolchain_program,
    resolve_host_bundle_root, resolve_placeholders, resolve_toolchain_in_roots,
    resolve_toolchain_root, resolve_toolchain_root_scoped, toolchain_search_roots,
    vendor_beside, BUNDLE_SYSROOT_SUBDIR,
};
pub(crate) use resolver::active_pack;
pub use toolchain::{
    attest_sandbox_mode, build_sandbox_path, host_mode_attestation, host_mode_unattested_message, ATTESTED_DIR, require_attested_sandbox_mode, build_sandbox_path_with, pack_rel_path_ok, rel_path_segments_ok, ro_bind_allowed, sha256_hex_ok, CommandEvents, CommandLimits, CommandPriority, FlagKind, PrepareStep, SandboxMode, SandboxSpec, Toolchain,
    ToolchainCommand,
};
