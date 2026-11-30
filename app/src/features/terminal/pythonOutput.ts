/**
 * Reading Python's output in the terminal: a traceback's `File "…", line N` as a place in the workspace, a
 * `unittest -v` line's outcome, and a test run's one-line summary. Pure functions, so the rules are tested here
 * rather than through the panel.
 */

/** A traceback location inside the learner's workspace: the text around it and the workspace-relative file. */
export interface PythonLocation {
  before: string;
  shown: string;
  file: string;
  line: number;
  after: string;
}

/**
 * The workspace-relative path of a file Python names, or null when it is outside the workspace (the standard
 * library, the toolchain). Python prints absolute paths: `/…/workspaces/<pack>/qdesk/capa.py` (or with
 * backslashes on Windows) is `qdesk/capa.py`; a relative path is already relative.
 */
export function workspaceRelative(path: string): string | null {
  const p = path.replace(/\\/g, "/");
  const m = /\/workspaces\/[^/]+\/(.+)$/.exec(p);
  if (m) return m[1];
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p) || p.startsWith("..") || p.startsWith("<")) return null;
  return p;
}

/** A directory in the app-data path: no spaces, except the macOS folder name that has one. */
const DIR = String.raw`(?:Application Support|[^/\\\s"'<>:|]+)`;
const WORKSPACE_PREFIX = new RegExp(
  String.raw`(?<![\w./\\-])(?:[A-Za-z]:)?[/\\](?:${DIR}[/\\])*?workspaces[/\\][^/\\\s"'<>:|]+[/\\]`,
  "g",
);

/**
 * A traceback's file as shown to the learner: `File "/…/com.crystalwarden.journeyman/workspaces/python/qdesk/capa.py"`
 * is shown as `File "qdesk/capa.py"`. Only Python's own `File "…"` frames are shortened, never what the learner's
 * program printed, so a lesson that prints an absolute path still shows it whole. Display only: the text a test or a
 * gate receives, and the lines the terminal keeps, still hold the full path. A path outside a workspace is left alone.
 */
export function displayWorkspacePaths(text: string): string {
  if (!text.includes("workspaces")) return text;
  return text.replace(/File "([^"]+)"/g, (_frame, path: string) => `File "${path.replace(WORKSPACE_PREFIX, "")}"`);
}

/** A traceback frame's file, from its `File "…", line N, in name` line. */
const FRAME = /^ {2}File "([^"]+)", line \d+/;

/** True for a frame the learner did not write: the standard library, the toolchain, or the pack's `gates` folder. */
function isKitFrame(path: string): boolean {
  const p = path.replace(/\\/g, "/");
  const own = workspaceRelative(p);
  return own === null || own.startsWith("gates/");
}

/**
 * A test run's tracebacks as the learner reads them: when a Python traceback passes through `unittest` (a failing
 * test, or a test file that could not be imported), the frames of the library and the pack's gates are left out, so
 * what remains is the learner's own frames and the error line, with a line saying how many were hidden. A traceback
 * that does not pass through `unittest` (a script's own) is shown whole. Display only: the kept lines, and what a gate
 * receives, still hold every frame.
 */
export function displayTracebacks(lines: string[]): string[] {
  if (!lines.some((l) => l.includes("unittest"))) return lines;
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    if (lines[i] !== "Traceback (most recent call last):") continue;
    let end = i + 1;
    while (end < lines.length && lines[end].startsWith(" ")) end++;
    const frames: { path: string; text: string[] }[] = [];
    for (let j = i + 1; j < end; j++) {
      const m = FRAME.exec(lines[j]);
      if (m || frames.length === 0) frames.push({ path: m ? m[1] : "", text: [lines[j]] });
      else frames[frames.length - 1].text.push(lines[j]);
    }
    const through = frames.some((f) => /\/unittest\//.test(f.path.replace(/\\/g, "/")));
    if (!through) continue;
    const kept = frames.filter((f) => f.path !== "" && !isKitFrame(f.path));
    const hidden = frames.length - kept.length;
    for (const f of kept) out.push(...f.text);
    if (hidden > 0) out.push(`  (${hidden} ${hidden === 1 ? "frame" : "frames"} of the test kit hidden)`);
    i = end - 1;
  }
  return out;
}

export function pythonLocation(text: string): PythonLocation | null {
  const m = /File "([^"]+)", line (\d+)/.exec(text);
  if (!m) return null;
  const file = workspaceRelative(m[1]);
  if (!file) return null;
  return {
    before: text.slice(0, m.index),
    shown: `File "${m[1]}", line ${m[2]}`,
    file,
    line: parseInt(m[2], 10),
    after: text.slice(m.index + m[0].length),
  };
}

/** A `unittest -v` result line: `test_x (gates.test_y.T.test_x) ... ok` or `... FAIL` / `... ERROR`. */
export function testLineOutcome(text: string): "ok" | "fail" | null {
  if (/\.\.\. ok$/.test(text)) return "ok";
  if (/\.\.\. (FAIL|ERROR)$/.test(text)) return "fail";
  return null;
}

/** One line after a test run: how many ran and which failed, from unittest's own closing lines. */
export function testSummary(output: string): string | null {
  const text = output.replace(/\r\n/g, "\n");
  const ran = /^Ran (\d+) tests? in/m.exec(text);
  if (!ran) return null;
  const total = parseInt(ran[1], 10);
  // unittest found nothing to run (it says NO TESTS RAN): nothing failed, and there are no details above.
  if (total === 0) return "No tests were found to run here.";
  if (/^OK\b/m.test(text)) return `✓ All ${total} ${total === 1 ? "test" : "tests"} passed.`;
  const counts = /^FAILED \(([^)]*)\)/m.exec(text)?.[1] ?? "";
  const n = (k: string) => parseInt(new RegExp(`${k}=(\\d+)`).exec(counts)?.[1] ?? "0", 10);
  const failing = n("failures") + n("errors");
  // A test file that cannot be imported is `ERROR: tests.test_rule (unittest.loader._FailedTest.tests.test_rule)`, a
  // dotted name, so the name takes dots as well as word characters.
  const names = [...new Set([...text.matchAll(/^(?:FAIL|ERROR): ([\w.]+) \(/gm)].map((m) => m[1]))];
  const totalFailing = Math.max(failing, names.length);
  // Every failure is either named or counted among the "more", so the line never counts more than it names.
  const shownNames = names.slice(0, 5);
  const more = totalFailing - shownNames.length;
  const list = shownNames.length ? `: ${shownNames.join(", ")}${more > 0 ? `, and ${more} more` : ""}` : "";
  return `✕ ${totalFailing} of ${total} ${total === 1 ? "test" : "tests"} failed${list}. The first failure's details are above.`;
}
