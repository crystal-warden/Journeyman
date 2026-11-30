// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { mount } from "../../a11y/axeRender";
import { parseErrorMap } from "../../content/errorTranslation";
import type { ToolchainManifest } from "../../flows/toolchain";
import { useLastRun } from "../now/lastRun";
import { StuckPanel } from "./StuckPanel";
import { recordedOutcome, stuckCards } from "./stuckCards";
import quillErrorsRaw from "./__fixtures__/quill_errors.json";

// The recorded last run and the Stuck? cards share one verdict (`runFailed`), so the panel's "Your last run" block,
// which holds the cards, appears for a Quill test run that exits 0 and prints FAILED. On 2026-11-15 the block and its card missing, because the record took the exit code alone.

const quillErrors = parseErrorMap(quillErrorsRaw);

// A Quill pack's `test` command as its manifest declares it (limits left out).
const quill = {
  kind: "quill",
  id: "quill-1.2.0",
  binary: "quill",
  sandbox: { mode: "host" },
  commands: [
    {
      name: "test",
      program: "quill",
      match_args: ["test"],
      argv: ["run", "-I", ".", "-I", "gates", "gates/run_gates.ql"],
      results_stream: "stdout",
      success_pattern: "^OK$",
      stdout_artifacts: "^(test_\\w+) \\.\\.\\. ok$",
      failed_artifacts: "^(test_\\w+) \\.\\.\\. FAIL$",
      events: { rerun: "quill_test_rerun", passed: "quill_test_passed", failed: "quill_test_failed" },
    },
  ],
} as ToolchainManifest;

const CRASHPAD =
  "Failed to initialize Crashpad.  Crash reporting will not be available.  Cause: while locating crashpad handler: unable to locate crashpad handler executable\n";
const quillFailed = `test_gate_prints_the_header ... FAIL
FAIL: test_gate_prints_the_header
Ran quill run report.ql
It printed
    'Hello, Quill'
Expected a line that reads
    'Quality desk: daily defect triage'

Ran 1 tests
FAILED (failures=1)
`;
const quillPassed = "test_gate_prints_the_header ... ok\n\nRan 1 tests\nOK\n";

// The Python pack's `test` command: unittest exits 1 on a failure and reports on stderr.
const python = {
  kind: "python",
  binary: "python",
  commands: [
    {
      name: "test",
      program: "python",
      match_args: ["-m", "unittest"],
      argv: ["-m", "unittest", "-v"],
      results_stream: "both",
      success_pattern: "^OK",
      failed_artifacts: "^(?:FAIL|ERROR): (test_\\w+)",
      events: { rerun: "python_test_rerun", passed: "python_test_passed", failed: "python_test_failed" },
    },
  ],
} as ToolchainManifest;
const pythonFailed = `test_total (tests.test_triage.TriageTests.test_total) ... FAIL

======================================================================
FAIL: test_total (tests.test_triage.TriageTests.test_total)
----------------------------------------------------------------------
Traceback (most recent call last):
  File "/ws/tests/test_triage.py", line 9, in test_total
    self.assertEqual(total(), 3)
AssertionError: 2 != 3

----------------------------------------------------------------------
Ran 1 test in 0.001s

FAILED (failures=1)
`;
const pythonPassed =
  "test_total ... ok\n\n----------------------------------------------------------------------\nRan 1 test in 0.001s\n\nOK\n";
const pythonErrors = parseErrorMap({ AssertionError: { title: "A check did not hold", plain: "p", fix: "f" } });

const files = ["report.ql", "triage.py", "tests/test_triage.py"];
const owned = new Set<string>(["tests/test_triage.py"]);

/** Record the run as the terminal does, then mount the panel with the run's cards and return its markup. */
async function panelAfter(
  toolchain: ToolchainManifest,
  command: string,
  success: boolean,
  ctx: { stdout: string; stderr: string },
  map: ReturnType<typeof parseErrorMap>,
) {
  const outcome = recordedOutcome(toolchain, "test", success, ctx, files, owned);
  useLastRun.getState().record({ chapterId: "ch-1", command, advanced: [], ...outcome });
  const view = await mount(
    <StuckPanel
      step={null}
      chapters={[]}
      currentChapterId="ch-1"
      labelFor={() => ""}
      explanations={stuckCards(toolchain, "test", success, ctx, map)}
      onReadChapter={() => {}}
      earlier={[]}
      onOpenFile={() => {}}
      mentorReady={false}
      onAskMentor={() => {}}
    />,
  );
  const html = view.container.innerHTML;
  await view.unmount();
  return { outcome, html };
}

describe("the last run's failure comes from the pack's own test verdict", () => {
  beforeEach(() => useLastRun.setState({ last: null }));

  it("a Quill test run that exits 0 and prints FAILED shows the failure block and its card", async () => {
    const { outcome, html } = await panelAfter(
      quill,
      "quill test",
      true,
      { stdout: quillFailed, stderr: CRASHPAD },
      quillErrors,
    );
    expect(outcome.success).toBe(false);
    expect(outcome.failure?.failedTests).toEqual(["test_gate_prints_the_header"]);
    expect(useLastRun.getState().last?.success).toBe(false);
    expect(html).toContain('data-qa="stuck-failure"');
    expect(html).toContain("Your last run");
    expect(html).toContain("<code>quill test</code> failed: <code>test_gate_prints_the_header</code>.");
    expect(html).toContain("A printed line differs from the one the test wants");
  });

  it("a passing Quill test run records a pass and shows neither the block nor a card", async () => {
    const { outcome, html } = await panelAfter(
      quill,
      "quill test",
      true,
      { stdout: quillPassed, stderr: CRASHPAD },
      quillErrors,
    );
    expect(outcome).toEqual({ success: true, failure: null, blame: null });
    expect(html).not.toContain('data-qa="stuck-failure"');
    expect(html).not.toContain("stuck-explain");
  });

  it("a Python test run is judged by its exit code, as before", async () => {
    const failed = await panelAfter(
      python,
      "python -m unittest",
      false,
      { stdout: "", stderr: pythonFailed },
      pythonErrors,
    );
    expect(failed.outcome.success).toBe(false);
    expect(failed.outcome.failure?.failedTests).toEqual(["test_total"]);
    expect(failed.outcome.failure?.errorLine).toBe("AssertionError: 2 != 3");
    expect(failed.html).toContain("<code>python -m unittest</code> failed: <code>test_total</code>.");
    expect(failed.html).toContain("A check did not hold");

    const passed = await panelAfter(
      python,
      "python -m unittest",
      true,
      { stdout: "", stderr: pythonPassed },
      pythonErrors,
    );
    expect(passed.outcome).toEqual({ success: true, failure: null, blame: null });
    expect(passed.html).not.toContain('data-qa="stuck-failure"');
  });

  it("a command other than test keeps its exit code as the verdict", () => {
    expect(recordedOutcome(quill, "run", true, { stdout: "FAILED\n", stderr: "" }, files, owned).success).toBe(true);
    expect(recordedOutcome(quill, "run", false, { stdout: "", stderr: "error: x\n" }, files, owned).success).toBe(
      false,
    );
  });
});
