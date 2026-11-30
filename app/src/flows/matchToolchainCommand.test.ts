import { describe, expect, it } from "vitest";
import { matchToolchainCommand, type ToolchainCommand } from "./toolchain";
import { toolchainOutcomeEvents } from "./observedEvents";

/** The Python pack's shape: every command is typed as `python ...`, told apart by its leading arguments. */
const python: ToolchainCommand[] = [
  {
    name: "run",
    program: "python",
    aliases: ["python3"],
    argv: [],
    passthrough_args: true,
    events: { passed: "python_run_passed", failed: "python_run_failed" },
  },
  {
    name: "test",
    program: "python",
    aliases: ["python3"],
    match_args: ["-m", "unittest"],
    argv: ["-m", "unittest", "-v"],
    passthrough_args: true,
    results_stream: "both",
    success_pattern: "^OK",
    stdout_artifacts: "^(test_\\w+) \\([\\w.]+\\) \\.\\.\\. ok$",
    failed_artifacts: "^(test_\\w+) \\([\\w.]+\\) \\.\\.\\. (?:FAIL|ERROR)$",
    events: { passed: "python_test_passed", failed: "python_test_failed" },
  },
  {
    name: "check",
    program: "python",
    match_args: ["-m", "py_compile"],
    argv: ["-m", "py_compile"],
    passthrough_args: true,
    events: { ok: "python_check_ok", failed: "python_check_failed" },
  },
];

/** The Rust pack's shape: `cargo <name>`, plus one command with a program of its own. */
const rust: ToolchainCommand[] = [
  { name: "test", argv: ["test"], passthrough_args: true, events: {} },
  { name: "run", argv: ["run"], passthrough_args: true, events: {} },
  { name: "rustc", program: "rustc", argv: [], passthrough_args: true, events: {} },
];

describe("matchToolchainCommand", () => {
  it("tells python commands apart by their leading arguments, most specific first", () => {
    expect(matchToolchainCommand(python, "python", ["python", "triage.py"])).toMatchObject({
      spec: { name: "run" },
      args: ["triage.py"],
    });
    expect(matchToolchainCommand(python, "python", ["python", "-m", "unittest"])).toMatchObject({
      spec: { name: "test" },
      args: [],
    });
    expect(matchToolchainCommand(python, "python", ["python", "-m", "unittest", "gates.test_p1"])).toMatchObject({
      spec: { name: "test" },
      args: ["gates.test_p1"],
    });
    expect(matchToolchainCommand(python, "python", ["python", "-m", "py_compile", "triage.py"])).toMatchObject({
      spec: { name: "check" },
      args: ["triage.py"],
    });
  });

  it("accepts an alias of the program", () => {
    expect(matchToolchainCommand(python, "python", ["python3", "-m", "unittest"])).toMatchObject({
      spec: { name: "test" },
    });
  });

  it("keeps the Rust pack's matching unchanged", () => {
    expect(matchToolchainCommand(rust, "cargo", ["cargo", "test", "gate_x"])).toMatchObject({
      spec: { name: "test" },
      args: ["gate_x"],
    });
    expect(matchToolchainCommand(rust, "cargo", ["rustc", "main.rs"])).toMatchObject({
      spec: { name: "rustc" },
      args: ["main.rs"],
    });
    expect(matchToolchainCommand(rust, "cargo", ["cargo", "fly"])).toBeNull();
  });
});

describe("results read from stderr", () => {
  const spec = { kind: "python", commands: python };
  const stderr = [
    "test_count_by_code (gates.test_p1.CountIt.test_count_by_code) ... ok",
    "test_threshold (gates.test_p1.CountIt.test_threshold) ... FAIL",
    "",
    "Ran 2 tests in 0.001s",
    "",
    "FAILED (failures=1)",
  ].join("\n");

  it("names each passing test from unittest's stderr", () => {
    const events = toolchainOutcomeEvents(spec, "test", false, { stdout: "", stderr });
    expect(events).toContain("python_test_passed@test_count_by_code");
    expect(events).not.toContain("python_test_passed@test_threshold");
  });

  it("passes only when unittest says OK", () => {
    const ok = "test_a (gates.t.C.test_a) ... ok\n\nRan 1 test in 0.001s\n\nOK";
    expect(toolchainOutcomeEvents(spec, "test", true, { stdout: "", stderr: ok })).toContain("python_test_passed");
  });
});

describe("a test that fails, named (red-first)", () => {
  const spec = { kind: "python", commands: python };
  const stderr = [
    "test_gate_report (gates.test_p1.Gate.test_gate_report) ... ok",
    "test_hold_from_ten_units (test_rules.Rules.test_hold_from_ten_units) ... FAIL",
    "test_review_unknown (test_rules.Rules.test_review_unknown) ... ERROR",
    "",
    "FAILED (failures=1, errors=1)",
  ].join("\n");

  it("emits <failed>@<name> for each failing or erroring test, and no passed@ for them", () => {
    const events = toolchainOutcomeEvents(spec, "test", false, { stdout: "", stderr });
    expect(events).toContain("python_test_failed@test_hold_from_ten_units");
    expect(events).toContain("python_test_failed@test_review_unknown");
    expect(events).toContain("python_test_passed@test_gate_report");
    expect(events).not.toContain("python_test_failed@test_gate_report");
  });

  it("delivers the learner's named failure first, and then not the bare failure", async () => {
    const { deliverOutcome } = await import("./observedEvents");
    const seen: string[] = [];
    // The step waits for the learner's own new test to fail.
    let step = "write_the_test";
    const emit = async (event: string) => {
      seen.push(event);
      if (step === "write_the_test" && event === "python_test_failed@test_hold_from_ten_units")
        return (step = "make_it_pass");
      return null;
    };
    const advanced = await deliverOutcome(emit, spec, "test", false, { stdout: "", stderr });
    expect(advanced).toEqual(["make_it_pass"]);
    expect(seen).not.toContain("python_test_failed");
  });

  it("can name the failing test module instead, across a docstring line and an import failure", () => {
    // The Python pack's pattern: the lesson names the file, the learner names the tests, so the step waits for
    // the module. A module that cannot import yet, and a test whose docstring pushes its result to the next line,
    // are both the learner's red.
    const module = String.raw`^(?:test_\w+ \(|tests\.\w+ \(unittest\.loader\._FailedTest\.)(tests\.\w+)(?:\.\w+\.test_\w+)?\)(?:\n[^\n]*)? \.\.\. (?:FAIL|ERROR)$`;
    const byModule = {
      kind: "python",
      commands: python.map((c) => (c.name === "test" ? { ...c, failed_artifacts: module } : c)),
    };
    const out = (lines: string[]) =>
      toolchainOutcomeEvents(byModule, "test", false, { stdout: "", stderr: lines.join("\n") });
    expect(out(["tests.test_capa (unittest.loader._FailedTest.tests.test_capa) ... ERROR"])).toContain(
      "python_test_failed@tests.test_capa",
    );
    const events = out([
      "test_gate_x (gates.test_g.Gate.test_gate_x) ... FAIL",
      "test_minor (tests.test_capa.DueDateTests.test_minor)",
      "A minor CAPA is due in thirty days. ... FAIL",
      "test_major (tests.test_more.T.test_major) ... ok",
    ]);
    expect(events.filter((e) => e.startsWith("python_test_failed@"))).toEqual(["python_test_failed@tests.test_capa"]);
  });
});

describe("a named result moves the flow once", () => {
  it("does not take a red-first lesson past its next step on the same failure", async () => {
    const { deliverOutcome } = await import("./observedEvents");
    const module = String.raw`^(?:test_\w+ \(|tests\.\w+ \(unittest\.loader\._FailedTest\.)(tests\.\w+)(?:\.\w+\.test_\w+)?\)(?:\n[^\n]*)? \.\.\. (?:FAIL|ERROR)$`;
    const spec = {
      kind: "python",
      commands: python.map((c) => (c.name === "test" ? { ...c, failed_artifacts: module } : c)),
    };
    // lib-unittest: brief -> write on the learner's module failing; write -> read_error on it failing again.
    const edges: Record<string, Record<string, string>> = {
      brief: { "python_test_failed@tests.test_capa": "write" },
      write: { "python_test_failed@tests.test_capa": "read_error" },
    };
    let step = "brief";
    const emit = async (event: string) => {
      const next = edges[step]?.[event];
      if (!next) return null;
      return (step = next);
    };
    const stderr = "tests.test_capa (unittest.loader._FailedTest.tests.test_capa) ... ERROR\n\nFAILED (errors=1)";
    expect(await deliverOutcome(emit, spec, "test", false, { stdout: "", stderr })).toEqual(["write"]);
    expect(step).toBe("write");
  });
});
