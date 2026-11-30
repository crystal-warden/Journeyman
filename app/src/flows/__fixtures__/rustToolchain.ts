import type { ToolchainManifest } from "../toolchain";
import { toolchainOutcomeEvents } from "../observedEvents";

/**
 * A Rust toolchain declaration for TESTS: the UI-facing subset (grammar, events, entry, debugger) of
 * what the rust-book pack declares. It used to be the shell's `DEFAULT_RUST_TOOLCHAIN`, the language
 * the shell fell back to when a pack declared none. The shell names no default language now (absent
 * means none), so it lives here, for the tests that need a
 * realistic Rust declaration.
 */
export const RUST_TOOLCHAIN_FIXTURE: ToolchainManifest = {
  kind: "rust",
  id: "rust-bundled",
  diagnostics_format: "rustc",
  checkpoints: "jm-checkpoint/1",
  debugger: "lldb-dap",
  binary: "cargo",
  entry_file: "src/main.rs",
  entry_event: "main_rs_opened",
  commands: [
    { name: "check", argv: ["check"], events: { rerun: "cargo_check_rerun", passed: "cargo_check_passed", failed: "cargo_check_failed" } },
    { name: "build", argv: ["build"], events: { rerun: "cargo_build_rerun", passed: "cargo_build_passed", failed: "cargo_build_failed" } },
    { name: "run", argv: ["run"], passthrough_args: true, events: { rerun: "cargo_run_rerun", passed: "cargo_run_passed", failed: "cargo_run_failed" } },
    { name: "test", argv: ["test"], passthrough_args: true, events: { rerun: "cargo_test_rerun", passed: "cargo_test_passed", failed: "cargo_test_failed" } },
    { name: "add", argv: ["add"], events: { ok: "cargo_add_ok", failed: "cargo_add_failed" } },
    { name: "new", argv: ["new"], flags: { "--bin": "switch", "--lib": "switch", "--vcs": "value" }, events: { ok: "cargo_new_ok", failed: "cargo_new_failed" } },
    { name: "install", argv: ["install"], flags: { "--path": "value", "--force": "switch" }, events: { ok: "cargo_install_ok", failed: "cargo_install_failed" } },
    { name: "rustc", program: "rustc", argv: ["--sysroot=${root}"], passthrough_args: true, events: { ok: "rustc_ok", failed: "rustc_failed" } },
  ],
  run: {
    learner_env: {
      RUST_BACKTRACE: ["0", "1", "full"],
    },
  },
  events: ["rustup_install_invoked", "rustc_version_checked", "cargo_version_checked", "program_run_ok", "program_run_failed"],
};

/** The events a Rust command's outcome delivers, under the fixture's declaration. */
export function cargoOutcomeEvents(subcommand: string, success: boolean): string[] {
  return toolchainOutcomeEvents(RUST_TOOLCHAIN_FIXTURE, subcommand, success);
}
