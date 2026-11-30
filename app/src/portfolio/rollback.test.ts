import { describe, expect, it } from "vitest";
import type { ToolchainManifest } from "../flows/toolchain";
import { parsePortfolioIndex } from "./portfolio";
import { describeRollback, isFullTestRun, packOwnedPaths, rollbackLabel, testRunPassed } from "./rollback";
import useAppTerminalSrc from "../features/app/useAppTerminal.ts?raw";

const python = {
  kind: "python",
  binary: "python",
  commands: [
    {
      name: "test",
      program: "python",
      match_args: ["-m", "unittest"],
      argv: ["-m", "unittest", "-v"],
      passthrough_args: true,
      success_pattern: "^OK",
      results_stream: "both",
      events: { rerun: "python_test_rerun", passed: "python_test_passed", failed: "python_test_failed" },
    },
  ],
} as ToolchainManifest;

describe("the learner's last working version", () => {
  it("is taken on a full test run only: every test, from the workspace's top", () => {
    expect(isFullTestRun("test", [], "")).toBe(true);
    expect(isFullTestRun("test", ["-v"], "")).toBe(true);
    expect(isFullTestRun("test", ["tests.test_capa"], "")).toBe(false);
    expect(isFullTestRun("test", ["-k", "capa"], "")).toBe(false);
    expect(isFullTestRun("test", ["-kcapa"], "")).toBe(false);
    expect(isFullTestRun("test", ["-p", "qc-core"], "")).toBe(false);
    expect(isFullTestRun("test", [], "qdesk")).toBe(false);
    expect(isFullTestRun("run", [], "")).toBe(false);
  });

  it("is kept only when the run reached the command's own result, not merely exited 0", () => {
    expect(testRunPassed(python, true, { stdout: "", stderr: "Ran 4 tests in 0.01s\n\nOK\n" })).toBe(true);
    expect(testRunPassed(python, true, { stdout: "", stderr: "Ran 0 tests\n\nNO TESTS RAN\n" })).toBe(false);
    expect(testRunPassed(python, false, { stdout: "", stderr: "FAILED (failures=1)\n" })).toBe(false);
    expect(testRunPassed(null, true, {})).toBe(false);
  });

  it("never holds the pack's tests", () => {
    const sha = "a".repeat(64);
    const idx = parsePortfolioIndex({
      format: "journeyman-portfolio/1",
      lessons: {
        "tut-03": [
          { path: "gates/test_week.py", source: "p/a", sha256: sha, mode: "gate" },
          { path: "qdesk/totals.py", source: "p/b", sha256: sha, mode: "starter" },
        ],
      },
      retired: { "tut-04": ["gates/test_act1.py"] },
      checkpoints: {},
    });
    // A starter file is the learner's once written, so it is part of their working version.
    expect(packOwnedPaths(idx)).toEqual(["gates/test_act1.py", "gates/test_week.py"]);
    expect(packOwnedPaths(null)).toEqual([]);
  });

  it("archives into a folder the workspace accepts, and says what moved", () => {
    expect(rollbackLabel("20261025-101500")).toBe("rollback-20261025-101500");
    expect(
      describeRollback({
        restored: ["qdesk/totals.py"],
        archived: ["archive/rollback-x/qdesk/totals.py"],
        moved: ["archive/rollback-x/qdesk/extra.py"],
        unchanged: ["qdesk/same.py"],
      }),
    ).toEqual([
      "kept your previous version at archive/rollback-x/qdesk/totals.py",
      "moved qdesk/extra.py (added since then) to archive/rollback-x/qdesk/extra.py",
      "restored qdesk/totals.py from your last working version",
    ]);
  });

  it("is not a practice-record event and moves no lesson step", () => {
    // Source pin: the rollback path writes files and the terminal, nothing else.
    const body = useAppTerminalSrc.slice(
      useAppTerminalSrc.indexOf("const rollBack = async"),
      useAppTerminalSrc.indexOf("const qa = useQaBuild"),
    );
    expect(body.length).toBeGreaterThan(0);
    expect(body).not.toMatch(/recordWork|studySession|guidedFlow|emit/);
  });

  it("the terminal's checkpoint commands exist in QA builds only", () => {
    expect(useAppTerminalSrc).toContain("portfolioCommand: portfolio && qa ? portfolioCommand : undefined");
  });
});
