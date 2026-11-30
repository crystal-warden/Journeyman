import { describe, expect, it } from "vitest";
import { pointAtTests, summarizeFailure, withTestFailures } from "./failure";

const FAILED = String.raw`^(test_\w+) \([\w.]+\) \.\.\. (?:FAIL|ERROR)$`;

describe("summarizeFailure", () => {
  it("names the failing tests and the first failure's block from a long unittest log", () => {
    const log = [
      ...Array.from({ length: 40 }, (_, i) => `test_ok_${i} (gates.test_g.G.test_ok_${i}) ... ok`),
      "test_major (tests.test_capa.DueDates.test_major) ... FAIL",
      "test_minor (tests.test_capa.DueDates.test_minor) ... ERROR",
      "",
      "======================================================================",
      "FAIL: test_major (tests.test_capa.DueDates.test_major)",
      "----------------------------------------------------------------------",
      "Traceback (most recent call last):",
      '  File "tests/test_capa.py", line 9, in test_major',
      "    self.assertEqual(due_date(capa), date(2026, 11, 26))",
      "AssertionError: datetime.date(2026, 11, 12) != datetime.date(2026, 11, 26)",
      "",
      "======================================================================",
      "ERROR: test_minor (tests.test_capa.DueDates.test_minor)",
      "----------------------------------------------------------------------",
      "NameError: name 'capa' is not defined",
      "",
      "----------------------------------------------------------------------",
      "Ran 42 tests in 0.010s",
      "",
      "FAILED (failures=1, errors=1)",
    ].join("\n");
    const s = summarizeFailure(log, FAILED);
    expect(s.failedTests).toEqual(["test_major", "test_minor"]);
    expect(s.excerpt[0]).toBe("FAIL: test_major (tests.test_capa.DueDates.test_major)");
    expect(s.excerpt).toContain("AssertionError: datetime.date(2026, 11, 12) != datetime.date(2026, 11, 26)");
    expect(s.excerpt.some((l) => l.startsWith("ERROR:"))).toBe(false);
    expect(s.errorLine).toBe("AssertionError: datetime.date(2026, 11, 12) != datetime.date(2026, 11, 26)");
  });

  it("shows the block of the test the run named first, with workspace paths shortened", () => {
    const log = [
      "ERROR: test_gate_x (gates.test_g.Gate.test_gate_x)",
      "----------------------------------------------------------------------",
      "KeyError: 'records'",
      "",
      "======================================================================",
      "ERROR: tests.test_capa (unittest.loader._FailedTest.tests.test_capa)",
      "----------------------------------------------------------------------",
      "ImportError: Failed to import test module: tests.test_capa",
      '  File "/home/learner/.local/share/app/workspaces/python/tests/test_capa.py", line 4, in <module>',
      '  File "/home/learner/.local/share/app/toolchains/python/aarch64-unknown-linux-gnu/sysroot/lib/python3.14/importlib/__init__.py", line 88',
      "ModuleNotFoundError: No module named 'qdesk.capa'",
    ].join("\n");
    const s = summarizeFailure(log, String.raw`^(?:test_\w+ \(|ERROR: )(tests\.\w+)`);
    expect(s.failedTests).toEqual(["tests.test_capa"]);
    expect(s.excerpt[0]).toContain("tests.test_capa");
    expect(s.excerpt).toContain('  File "tests/test_capa.py", line 4, in <module>');
    expect(s.excerpt).toContain('  File "<python3.14>/importlib/__init__.py", line 88');
    expect(s.excerpt[s.excerpt.length - 1]).toBe("ModuleNotFoundError: No module named 'qdesk.capa'");
    expect(s.errorLine).toBe("ModuleNotFoundError: No module named 'qdesk.capa'");
  });

  it("reads a program's traceback", () => {
    const out = [
      "Quality desk: daily defect triage",
      "Traceback (most recent call last):",
      '  File "triage.py", line 4, in <module>',
      "    print(lots['L1009'])",
      "KeyError: 'L1009'",
    ].join("\n");
    const s = summarizeFailure(out);
    expect(s.errorLine).toBe("KeyError: 'L1009'");
    expect(s.excerpt[0]).toBe("Traceback (most recent call last):");
    expect(s.failedTests).toEqual([]);
  });

  it("reads a compiler diagnostic", () => {
    const out = [
      "   Compiling receive v0.1.0",
      "error[E0382]: borrow of moved value: `label`",
      " --> src/main.rs:7:20",
      "error: could not compile `receive`",
    ].join("\n");
    const s = summarizeFailure(out);
    expect(s.errorLine).toBe("error[E0382]: borrow of moved value: `label`");
    expect(s.excerpt[0]).toBe("   Compiling receive v0.1.0");
  });

  it("is empty for output with no failure in it, and survives a bad pattern", () => {
    expect(summarizeFailure("all good\nOK", "([")).toEqual({ failedTests: [], errorLine: null, excerpt: [] });
  });
});

describe("pointAtTests", () => {
  // The gate prints its tests alphabetically, so a later step's failure can come first (2026-11-09).
  const log = [
    "test_gate_a_late (gates.test_g.G.test_gate_a_late) ... FAIL",
    "test_gate_b_first (gates.test_g.G.test_gate_b_first) ... FAIL",
    "",
    "======================================================================",
    "FAIL: test_gate_a_late (gates.test_g.G.test_gate_a_late)",
    "----------------------------------------------------------------------",
    "AssertionError: Expected a line that reads 'Watch: ACME'",
    "",
    "======================================================================",
    "FAIL: test_gate_b_first (gates.test_g.G.test_gate_b_first)",
    "----------------------------------------------------------------------",
    "AssertionError: Expected a name holds",
    "",
    "----------------------------------------------------------------------",
    "Ran 2 tests in 0.010s",
    "FAILED (failures=2)",
  ].join("\n");
  const summary = withTestFailures(summarizeFailure(log, FAILED), log, FAILED, [], new Set());

  it("shows the failure of the step's own test before one the run printed first", () => {
    expect(summary.errorLine).toBe("AssertionError: Expected a line that reads 'Watch: ACME'");
    const { failure } = pointAtTests(summary, null, ["test_gate_b_first", "test_gate_a_late"]);
    expect(failure.failedTests).toEqual(["test_gate_b_first", "test_gate_a_late"]);
    expect(failure.errorLine).toBe("AssertionError: Expected a name holds");
    expect(failure.excerpt[0]).toBe("FAIL: test_gate_b_first (gates.test_g.G.test_gate_b_first)");
  });

  it("leaves the failure as it was when none of the step's tests failed", () => {
    expect(pointAtTests(summary, null, ["test_other"]).failure).toBe(summary);
    expect(pointAtTests(summary, null, []).failure).toBe(summary);
  });
});
