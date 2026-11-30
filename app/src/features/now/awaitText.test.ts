import { describe, expect, it } from "vitest";
import type { ToolchainManifest } from "../../flows/toolchain";
import { describeAwaited, describeAwaiting, stepCommands, stepInstruction } from "./awaitText";

const python = {
  kind: "python",
  binary: "python",
  entry_file: "triage.py",
  entry_event: "python_file_opened",
  commands: [
    {
      name: "run",
      program: "python",
      aliases: ["python3"],
      argv: [],
      passthrough_args: true,
      events: { rerun: "python_run_rerun", passed: "python_run_passed", failed: "python_run_failed" },
    },
    {
      name: "test",
      program: "python",
      aliases: ["python3"],
      match_args: ["-m", "unittest"],
      argv: ["-m", "unittest", "-v"],
      passthrough_args: true,
      events: { rerun: "python_test_rerun", passed: "python_test_passed", failed: "python_test_failed" },
    },
    {
      name: "check",
      program: "python",
      match_args: ["-m", "py_compile"],
      argv: ["-m", "py_compile"],
      passthrough_args: true,
      events: { ok: "python_check_ok", failed: "python_check_failed" },
    },
  ],
} as ToolchainManifest;

const rust = {
  kind: "rust",
  binary: "cargo",
  commands: [
    {
      name: "test",
      argv: ["test"],
      passthrough_args: true,
      events: { passed: "cargo_test_passed", failed: "cargo_test_failed" },
    },
  ],
} as ToolchainManifest;

describe("what a step waits for, in words", () => {
  it("says what the debugger has to do", () => {
    expect(describeAwaited("debug_breakpoint_hit@totals.py", python)).toBe(
      "the debugger stops at a breakpoint in `totals.py`",
    );
    expect(describeAwaited("debug_stopped@totals.py:12", python)).toBe("the debugger stops at line 12 of `totals.py`");
    expect(describeAwaited("debug_stopped", python)).toBe("the debugger stops at a breakpoint or a step");
    expect(describeAwaited("debug_breakpoint_hit", null)).toBe("the debugger stops at a breakpoint");
  });

  it("names the command as typed, and its outcome", () => {
    expect(describeAwaited("python_test_failed", python)).toBe("`python -m unittest` runs and fails");
    expect(describeAwaited("python_run_passed", python)).toBe("`python triage.py` runs without an error");
    expect(describeAwaited("python_run_failed", python, ["python -m unittest", "python floor.py"])).toBe(
      "`python floor.py` stops with an error",
    );
    expect(describeAwaited("python_test_rerun", python)).toBe("you run `python -m unittest` again");
    expect(describeAwaited("python_check_ok", python)).toBe("`python -m py_compile` finds no errors");
    expect(describeAwaited("cargo_test_failed", rust)).toBe("`cargo test` runs and fails");
  });

  it("names a test module or one test when the event does", () => {
    expect(describeAwaited("python_test_failed@tests.test_capa", python)).toBe(
      "`python -m unittest` runs and a test in `tests/test_capa.py` fails",
    );
    expect(describeAwaited("cargo_test_passed@gate_ch03_units", rust)).toBe(
      "`cargo test` runs and `gate_ch03_units` passes",
    );
  });

  it("describes the shell's own events, and shows an unknown one as itself", () => {
    expect(describeAwaited("quiz_set_complete", python)).toBe("you finish the question set");
    expect(describeAwaited("python_file_opened", python)).toBe("you open `triage.py`");
    expect(describeAwaited("mystery_event", python)).toBe("you finish what this step asks");
    expect(describeAwaited("python_version_checked", python)).toBe("you run `python --version`");
  });

  it("joins a step's events, dropping repeats", () => {
    expect(describeAwaiting(["python_test_failed", "python_test_passed", "python_test_failed"], python)).toBe(
      "`python -m unittest` runs and fails, or `python -m unittest` runs and passes",
    );
  });
});

describe("a step's commands and its first instruction", () => {
  const brief = [
    "Mike keeps the night's findings in a file. Jayce wants a report.",
    "",
    "**This lesson.** You print the first finding. `test_gate_x` checks it. Afterward you can explain print.",
    "",
    "Run `python -m unittest` and watch `test_gate_prints_the_first_finding` fail.",
  ].join("\n");

  it("finds commands the learner types, not names or placeholders", () => {
    expect(stepCommands(brief, python)).toEqual(["python -m unittest"]);
    expect(
      stepCommands(
        "Run `python triage.py`, then `python3 -m unittest`; `python <file>` and `python` alone are not chips.",
        python,
      ),
    ).toEqual(["python triage.py", "python3 -m unittest"]);
    expect(stepCommands("Run `cargo test` and `cargo run`.", rust)).toEqual(["cargo test", "cargo run"]);
  });

  it("shows the paragraph that holds the first command, never the story or the summary", () => {
    expect(stepInstruction(brief, python)).toBe(
      "Run `python -m unittest` and watch `test_gate_prints_the_first_finding` fail.",
    );
    expect(stepInstruction("Answer the short question set below the lesson.", python)).toBe(
      "Answer the short question set below the lesson.",
    );
  });
});
