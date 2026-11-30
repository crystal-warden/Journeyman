import { describe, expect, it } from "vitest";
import {
  displayTracebacks,
  displayWorkspacePaths,
  pythonLocation,
  testLineOutcome,
  testSummary,
  workspaceRelative,
} from "./pythonOutput";

describe("reading Python's output", () => {
  it("turns a traceback's workspace file into a workspace path, on macOS, Linux and Windows", () => {
    expect(
      workspaceRelative(
        "/Users/learner/Library/Application Support/com.crystalwarden.journeyman/workspaces/python/qdesk/capa.py",
      ),
    ).toBe("qdesk/capa.py");
    expect(
      workspaceRelative("C:\\Users\\f\\AppData\\Roaming\\com.crystalwarden.journeyman\\workspaces\\python\\triage.py"),
    ).toBe("triage.py");
    expect(workspaceRelative("qdesk/capa.py")).toBe("qdesk/capa.py");
  });

  it("leaves the standard library and frozen modules alone", () => {
    expect(workspaceRelative("/opt/toolchains/python/lib/python3.14/unittest/case.py")).toBeNull();
    expect(workspaceRelative("<frozen runpy>")).toBeNull();
  });

  it("finds the location in a traceback line", () => {
    const loc = pythonLocation('  File "/x/workspaces/python/qdesk/capa.py", line 7, in due_date');
    expect(loc).toMatchObject({ file: "qdesk/capa.py", line: 7, before: "  ", after: ", in due_date" });
  });

  it("marks unittest result lines", () => {
    expect(testLineOutcome("test_counts (gates.test_x.Gate.test_counts) ... ok")).toBe("ok");
    expect(testLineOutcome("test_counts (gates.test_x.Gate.test_counts) ... FAIL")).toBe("fail");
    expect(testLineOutcome("Ran 3 tests in 0.01s")).toBeNull();
  });

  it("sums a run up in one line", () => {
    const red =
      "test_a (t.T.test_a) ... ok\ntest_b (t.T.test_b) ... FAIL\n\n======\nFAIL: test_b (t.T.test_b)\n------\nRan 2 tests in 0.001s\n\nFAILED (failures=1)\n";
    expect(testSummary(red)).toBe("✕ 1 of 2 tests failed: test_b. The first failure's details are above.");
    expect(testSummary("\n----\nRan 0 tests in 0.000s\n\nNO TESTS RAN\n")).toBe("No tests were found to run here.");
    expect(testSummary("Ran 205 tests in 1.2s\n\nOK\n")).toBe("✓ All 205 tests passed.");
    expect(testSummary("python: can't open file")).toBeNull();
  });

  it("names a test file that could not be imported, and counts only what it names or calls 'more'", () => {
    // Real `python -m unittest` output (Python 3.15): the import failure carries a dotted name.
    const run = [
      "ERROR: tests.test_bad (unittest.loader._FailedTest.tests.test_bad)",
      "FAIL: test_gate_a (gates.test_x.Gate.test_gate_a)",
      "FAIL: test_gate_b (gates.test_x.Gate.test_gate_b)",
      "Ran 58 tests in 13.7s",
      "FAILED (failures=2, errors=1)",
    ].join("\n");
    expect(testSummary(run)).toBe(
      "✕ 3 of 58 tests failed: tests.test_bad, test_gate_a, test_gate_b. The first failure's details are above.",
    );
    // A header the pattern does not read still counts, as "more", never as a silent gap.
    const odd = ["FAIL: test_gate_a (gates.test_x.Gate.test_gate_a)", "Ran 4 tests in 1s", "FAILED (failures=3)"].join(
      "\n",
    );
    expect(testSummary(odd)).toBe(
      "✕ 3 of 4 tests failed: test_gate_a, and 2 more. The first failure's details are above.",
    );
  });
});

import { typedCommand } from "./terminalRunner";

describe("how a command is shown as typed", () => {
  it("uses the program for commands typed through it, and the name for commands typed by name", () => {
    expect(
      typedCommand("python", { name: "test", program: "python", match_args: ["-m", "unittest"], aliases: ["python3"] }),
    ).toBe("python -m unittest");
    expect(typedCommand("python", { name: "debug", program: "python", aliases: ["debug"] })).toBe("debug");
    expect(typedCommand("python", { name: "codemap", program: "python", aliases: ["codemap"] })).toBe("codemap");
    expect(typedCommand("cargo", { name: "check" })).toBe("cargo check");
  });
});

describe("showing workspace paths as the learner knows them", () => {
  const mac = "/Users/learner/Library/Application Support/com.crystalwarden.journeyman/workspaces/python";
  it("shows a file inside the workspace relative to it, on Linux, macOS and Windows", () => {
    expect(
      displayWorkspacePaths(
        '  File "/home/u/.local/share/com.crystalwarden.journeyman/workspaces/python/qdesk/capa.py", line 9, in f',
      ),
    ).toBe('  File "qdesk/capa.py", line 9, in f');
    expect(displayWorkspacePaths(`File "${mac}/step.py", line 3`)).toBe('File "step.py", line 3');
    expect(
      displayWorkspacePaths(
        'File "C:\\Users\\a\\AppData\\Roaming\\com.crystalwarden.journeyman\\workspaces\\python\\step.py", line 3',
      ),
    ).toBe('File "step.py", line 3');
  });

  it("shortens only traceback frames, and leaves a printed path, other paths and text alone", () => {
    const out = `File "${mac}/gates/b.py", line 4\n${mac}/a.py\n  File "/usr/lib/python3.13/unittest/case.py", line 58\nplain text`;
    expect(displayWorkspacePaths(out)).toBe(
      `File "gates/b.py", line 4\n${mac}/a.py\n  File "/usr/lib/python3.13/unittest/case.py", line 58\nplain text`,
    );
    expect(displayWorkspacePaths("see the workspaces folder")).toBe("see the workspaces folder");
  });

  it("does not change what the text says, so a gate's own output is read from the unchanged lines", () => {
    const line = `File "${mac}/x.py", line 1`;
    displayWorkspacePaths(line);
    expect(line).toContain("workspaces");
  });
});

describe("displayTracebacks", () => {
  const WS = "/home/u/.local/share/com.crystalwarden.journeyman/workspaces/python";
  const LIB = "/home/u/.local/share/com.crystalwarden.journeyman/toolchains/python/x/lib/python3.15";
  const missing = [
    "ERROR: test_gate_exports (gates.test_exports.G.test_gate_exports)",
    "----------------------------------------------------------------------",
    "Traceback (most recent call last):",
    `  File "${LIB}/unittest/case.py", line 58, in testPartExecutor`,
    "    yield",
    `  File "${WS}/gates/test_exports.py", line 12, in test_gate_exports`,
    "    night = mod.night",
    `  File "${WS}/gates/harness.py", line 182, in __getattr__`,
    '    raise Missing(f"Read {name}")',
    `  File "${WS}/qdesk/exports.py", line 4, in triage`,
    "    return night()",
    "NameError: name 'night' is not defined",
    "",
  ];

  it("keeps the learner's own frames and the error line, and says how many frames it hid", () => {
    const shown = displayTracebacks(missing);
    expect(shown.filter((l) => l.startsWith("  File"))).toEqual([`  File "${WS}/qdesk/exports.py", line 4, in triage`]);
    expect(shown).toContain("    return night()");
    expect(shown).toContain("  (3 frames of the test kit hidden)");
    expect(shown).toContain("NameError: name 'night' is not defined");
    expect(shown.length).toBeLessThan(missing.length);
  });

  it("leaves the kept lines as they were, and a traceback that does not pass through unittest whole", () => {
    const before = [...missing];
    displayTracebacks(missing);
    expect(missing).toEqual(before);
    const own = [
      "Traceback (most recent call last):",
      `  File "${LIB}/json/decoder.py", line 1, in decode`,
      "    x",
      "ValueError: bad",
      "unittest is mentioned here",
    ];
    expect(displayTracebacks(own)).toEqual(own);
  });

  it("shows a bare header and the error line when no frame is the learner's", () => {
    const shown = displayTracebacks(missing.filter((l) => !l.includes("qdesk") && !l.includes("night()")));
    expect(shown).toContain("  (3 frames of the test kit hidden)");
    expect(shown.some((l) => l.startsWith("  File"))).toBe(false);
  });

  it("shortens real `python -m unittest` output: a name the learner has not written, and a test file that cannot be imported", () => {
    // Captured from the pack's toolchain (Python 3.15) with the paths moved to an app-data folder.
    const APP = "/home/u/.local/share/com.crystalwarden.journeyman";
    const TC = `${APP}/toolchains/python/aarch64-unknown-linux-gnu/lib/python3.15`;
    const missing = [
      "FAIL: test_gate_every_line_is_whole (gates.test_floor.Gate.test_gate_every_line_is_whole)",
      "----------------------------------------------------------------------",
      "Traceback (most recent call last):",
      `  File "${APP}/workspaces/python/gates/__init__.py", line 54, in _call_in_kit_shape`,
      "    return _call_test_method(self, method)",
      `  File "${TC}/unittest/case.py", line 637, in _callTestMethod`,
      "    result = method()",
      `  File "${APP}/workspaces/python/gates/test_floor.py", line 86, in test_gate_every_line_is_whole`,
      "    writer = floor.Writer(path)",
      "             ^^^^^^^^^^^^",
      `  File "${APP}/workspaces/python/gates/harness.py", line 182, in __getattr__`,
      '    raise Missing(f"Read {name} from {path}\nIt defines {shown}\nExpected a name {name}, which the lesson asks "',
      '                  "for")',
      "gates.harness.Missing: Read Writer from qdesk/floor.py",
      "It defines (none)",
      "Expected a name Writer, which the lesson asks for",
    ];
    const shown = displayTracebacks(missing);
    expect(shown).toEqual([
      missing[0],
      missing[1],
      missing[2],
      "  (4 frames of the test kit hidden)",
      ...missing.slice(13),
    ]);
    const unimportable = [
      "ERROR: tests.test_bad (unittest.loader._FailedTest.tests.test_bad)",
      "----------------------------------------------------------------------",
      "ImportError: Failed to import test module: tests.test_bad",
      "Traceback (most recent call last):",
      `  File "${TC}/unittest/loader.py", line 141, in loadTestsFromName`,
      "    module = __import__(module_name)",
      `  File "${APP}/workspaces/python/tests/test_bad.py", line 1, in <module>`,
      "    from qdesk import nonexistent_zzz",
      `ImportError: cannot import name 'nonexistent_zzz' from 'qdesk' (${APP}/workspaces/python/qdesk/__init__.py)`,
    ];
    const shownImport = displayTracebacks(unimportable);
    expect(shownImport).toContain("  (1 frame of the test kit hidden)");
    expect(shownImport.filter((l) => l.startsWith("  File"))).toEqual([unimportable[6]]);
  });
});
