import { describe, it, expect } from "vitest";
import { toolchainOutcomeEvents } from "./observedEvents";
import type { ToolchainManifest } from "./toolchain";

/**
 * The rust-book pack's gate observation, checked against real `cargo test` output (bundled 1.97): the
 * pattern must name a passing gate whether it is a unit test in a module, an integration test, a doc
 * test, or a compile-fail doc test, must never name a failed one, and a filter that matched nothing
 * (exit 0, "0 passed") must be `incomplete`, never `passed`. The strings below are the pack manifest's.
 */
const STDOUT_ARTIFACTS =
  "^test (?:\\S+ - )?(?:\\S+::)*(gate_\\w+)(?: \\(line \\d+\\))?(?: - compile fail)? \\.\\.\\. ok$";
const SUCCESS_PATTERN = "test result: ok\\. [1-9]";

const spec: ToolchainManifest = {
  kind: "rust",
  commands: [
    {
      name: "test",
      argv: ["test"],
      passthrough_args: true,
      success_pattern: SUCCESS_PATTERN,
      stdout_artifacts: STDOUT_ARTIFACTS,
      events: {
        rerun: "cargo_test_rerun",
        passed: "cargo_test_passed",
        failed: "cargo_test_failed",
        incomplete: "cargo_test_incomplete",
      },
    },
  ],
};

const run = (stdout: string, success = true) => toolchainOutcomeEvents(spec, "test", success, { args: [], stdout });

describe("gate observation from cargo test output", () => {
  it("names gates in every form cargo prints them", () => {
    const stdout = [
      "running 1 test",
      "test tests::gate_ch20_unit_in_module ... ok",
      "test gate_ch02_short_count_is_reported ... ok",
      "test src/lib.rs - gate_ch20_eaches_add (line 13) ... ok",
      "test src/lib.rs - gate_ch20_cases_never_add_to_eaches (line 6) - compile fail ... ok",
      "test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s",
    ].join("\n");
    const events = run(stdout);
    expect(events).toContain("cargo_test_passed");
    for (const gate of [
      "gate_ch20_unit_in_module",
      "gate_ch02_short_count_is_reported",
      "gate_ch20_eaches_add",
      "gate_ch20_cases_never_add_to_eaches",
    ]) {
      expect(events).toContain(`cargo_test_passed@${gate}`);
    }
  });

  it("never names a failed gate", () => {
    const stdout = [
      "test gate_ch02_short_count_is_reported ... FAILED",
      "test src/lib.rs - gate_ch20_cases_never_add_to_eaches (line 6) - compile fail ... FAILED",
      "test result: FAILED. 0 passed; 2 failed",
    ].join("\n");
    const events = run(stdout, false);
    expect(events).toContain("cargo_test_failed");
    expect(events.some((e) => e.includes("@gate_"))).toBe(false);
  });

  it("calls a filter that matched nothing incomplete, not passed", () => {
    const events = run("running 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 3 filtered out");
    expect(events).toContain("cargo_test_incomplete");
    expect(events).not.toContain("cargo_test_passed");
  });

  it("passes when any crate section ran a test, as a multi-crate workspace prints several", () => {
    const stdout = [
      "test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out",
      "test gate_ch07_dock_check_uses_qc_core ... ok",
      "test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out",
    ].join("\n");
    expect(run(stdout)).toContain("cargo_test_passed@gate_ch07_dock_check_uses_qc_core");
  });
});
