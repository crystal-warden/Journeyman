import { describe, it, expect } from "vitest";
import { parseErrorMap, translateErrors } from "../../content/errorTranslation";
import type { ToolchainManifest } from "../../flows/toolchain";
import { stuckCards } from "./stuckCards";
// The error map of a made-up pack, Quill (three keys), so no real language is named here.
import quillErrorsRaw from "./__fixtures__/quill_errors.json";

const quillErrors = parseErrorMap(quillErrorsRaw);

// A Quill pack's `test` and `run` commands as its manifest declares them (limits left out).
const quill: ToolchainManifest = {
  kind: "quill",
  id: "quill",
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
    { name: "run", argv: ["run", "-I", "."], events: { passed: "quill_run_passed", failed: "quill_run_failed" } },
  ],
} as ToolchainManifest;

const CRASHPAD =
  "Failed to initialize Crashpad.  Crash reporting will not be available.  Cause: while locating crashpad handler: unable to locate crashpad handler executable\n";

// What a made-up gate runner's `quill test` prints. The gate runner
// exits 0 either way and writes its whole report to stdout; stderr holds only Crashpad's line.
const starterStdout = `test_gate_prints_the_header ... FAIL
FAIL: test_gate_prints_the_header
Ran quill run report.ql
It printed
    'Hello, Quill'
Expected a line that reads
    'Quality desk: daily defect triage'

Ran 1 tests
FAILED (failures=1)
`;
const compileErrorStdout = `test_gate_prints_the_header ... FAIL
FAIL: test_gate_prints_the_header
Ran quill run report.ql
It printed
    '/ws/report.ql:2:11: error: use of unknown declaration 'undefined_name''
    '    print(undefined_name)'
    '          ^~~~~~~~~~~~~~'
    '/opt/quill/bin/quill: error: failed to parse the provided Quill source module'
Expected a line that reads
    'Quality desk: daily defect triage'

Ran 1 tests
FAILED (failures=1)
`;
const passingStdout = "test_gate_prints_the_header ... ok\n\nRan 1 tests\nOK\n";

const titles = (cards: { title: string }[]) => cards.map((c) => c.title);

describe("Stuck? cards for a Quill test run", () => {
  it("reads the pack's error map", () => {
    expect(Object.keys(quillErrors)).toHaveLength(3);
  });

  it("a failing check on stdout raises its card, though the run exited 0", () => {
    const cards = stuckCards(quill, "test", true, { stdout: starterStdout, stderr: CRASHPAD }, quillErrors);
    expect(titles(cards)).toEqual(["A printed line differs from the one the test wants"]);
    // The old stderr-only match found nothing here.
    expect(translateErrors(CRASHPAD, quillErrors)).toEqual([]);
  });

  it("a compiler error printed through the test comes first, and the cap holds", () => {
    const cards = stuckCards(quill, "test", true, { stdout: compileErrorStdout, stderr: CRASHPAD }, quillErrors);
    expect(titles(cards)).toEqual([
      "A name the compiler does not know",
      "A printed line differs from the one the test wants",
    ]);
    expect(cards.length).toBeLessThanOrEqual(2);
  });

  it("a missing Python's message raises the Python card", () => {
    const stdout =
      "test_gate_calls_python ... FAIL\nThis act needs Python 3 on this machine\n\nRan 1 tests\nFAILED (failures=1)\n";
    expect(titles(stuckCards(quill, "test", true, { stdout, stderr: CRASHPAD }, quillErrors))).toEqual([
      "Python 3 is not on this machine",
    ]);
  });

  it("a passing test run raises nothing", () => {
    expect(stuckCards(quill, "test", true, { stdout: passingStdout, stderr: CRASHPAD }, quillErrors)).toEqual([]);
  });

  it("a program's own stdout is not matched: run keeps stderr only", () => {
    const stdout = "use of unknown declaration is what the compiler says\n";
    expect(stuckCards(quill, "run", false, { stdout, stderr: "" }, quillErrors)).toEqual([]);
    const stderr = "/ws/a.ql:1:1: error: use of unknown declaration 'x'\n";
    expect(titles(stuckCards(quill, "run", false, { stdout: "", stderr }, quillErrors))).toEqual([
      "A name the compiler does not know",
    ]);
  });
});

// The Python pack's `test` command declares results_stream "both": unittest writes its report and tracebacks to stderr,
// so its stdout holds only what the learner's code printed, and its cards are matched on stderr exactly as before.
const python: ToolchainManifest = {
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
      events: { rerun: "python_test_rerun", passed: "python_test_passed", failed: "python_test_failed" },
    },
  ],
} as ToolchainManifest;
const pythonErrors = parseErrorMap({
  AssertionError: { title: "A check did not hold", plain: "p", fix: "f" },
  NameError: { title: "A name is used before it has a value", plain: "p", fix: "f" },
  ValueError: { title: "A value of the right type but the wrong content", plain: "p", fix: "f" },
  KeyError: { title: "A key the dictionary does not hold", plain: "p", fix: "f" },
});

describe("Stuck? cards for a Python test run are unchanged", () => {
  const stderr = `test_total (tests.test_triage.TriageTests.test_total) ... FAIL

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
  // The learner's code printed the names of errors it caught on purpose.
  const stdout = "caught ValueError\ncaught KeyError\n";

  it.each([
    ["a failed assertion", stderr, false],
    ["a NameError traceback", stderr.replace("AssertionError: 2 != 3", "NameError: name 'totl' is not defined"), false],
    ["a passing run", "test_total ... ok\n\nRan 1 test in 0.001s\n\nOK\n", true],
  ])("%s raises exactly the stderr-only cards", (_name, err, success) => {
    const before = success ? [] : translateErrors(err, pythonErrors);
    expect(stuckCards(python, "test", success, { stdout, stderr: err }, pythonErrors)).toEqual(before);
  });

  it("a failed assertion's card is the assertion's, not the errors the program printed", () => {
    expect(titles(stuckCards(python, "test", false, { stdout, stderr }, pythonErrors))).toEqual([
      "A check did not hold",
    ]);
  });
});
