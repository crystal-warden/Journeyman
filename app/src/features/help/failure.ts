/**
 * What a failed run says, in a few lines: which tests failed, the error line, and the first failure's own block.
 * The "Stuck?" panel shows it above the pack's explanation, so the learner reads the one failure that matters
 * instead of scrolling a long test log (2026-10-13).
 *
 * No toolchain is special-cased here. Failing tests are found with the pack's own `failed_artifacts` pattern;
 * the error line is the last line shaped like an exception or a compiler error, which covers Python tracebacks
 * (`KeyError: 'L1009'`) and rustc and cargo (`error[E0382]: borrow of moved value`, `error: test failed`).
 */
export interface FailureSummary {
  /** Tests the run named as failing, in order, without repeats. */
  failedTests: string[];
  /** The error line, e.g. `AssertionError: 3 != 4`. */
  errorLine: string | null;
  /** The first failure's block, at most `MAX_EXCERPT` lines. */
  excerpt: string[];
  /**
   * Every failing test's own block, error line and blamed line, so the panel can point at the failure that belongs to
   * the step the learner is on (`pointAtTests`) instead of whichever one the test log printed first. Set by
   * `withTestFailures`, which needs the workspace's files to tell the learner's frames from the gates'.
   */
  byTest?: Record<string, TestFailure>;
}

/** One failing test's block, error line and the line of the learner's code it blames. */
export interface TestFailure {
  excerpt: string[];
  errorLine: string | null;
  blame: CodeLine | null;
}

const MAX_EXCERPT = 10;
const ERROR_LINE =
  /^(?:[A-Z]\w*(?:Error|Exception|Exit|Interrupt)\b.*|error(?:\[\w+\])?:.*|thread '.*' panicked at .*)$/;
const RULE = /^(?:-{20,}|={20,})$/;

export function summarizeFailure(output: string, failedPattern?: string): FailureSummary {
  const lines = output.replace(/\r\n/g, "\n").split("\n");
  const failedTests: string[] = [];
  if (failedPattern) {
    let re: RegExp | null;
    try {
      re = new RegExp(failedPattern, "gm");
    } catch {
      re = null; // a malformed pack pattern names no tests rather than breaking the panel
    }
    for (const m of re ? output.matchAll(re) : []) {
      const name = m[1] ?? m[0];
      if (!failedTests.includes(name)) failedTests.push(name);
    }
  }
  // The error line of the failure the excerpt shows, so the two agree; otherwise the run's last one.
  const excerpt = firstBlock(lines, failedTests[0]).map(shortenPaths);
  const lastError = (from: string[]) =>
    [...from]
      .reverse()
      .find((l) => ERROR_LINE.test(l.trim()))
      ?.trim() ?? null;
  return { failedTests, errorLine: lastError(excerpt) ?? lastError(lines), excerpt };
}

/**
 * The first failure's block: unittest's `FAIL: …` / `ERROR: …` section up to its closing rule, or else the
 * traceback or diagnostic that ends at the error line.
 */
function firstBlock(lines: string[], prefer?: string): string[] {
  return trimBlock(firstBlockLines(lines, prefer));
}

/** The first failure's block, whole. */
function firstBlockLines(lines: string[], prefer?: string): string[] {
  const header = (l: string) => /^(?:FAIL|ERROR): /.test(l);
  // The block of the failure the run named first (the learner's own test, before a gate's), else the first.
  const exact = prefer ? lines.findIndex((l) => header(l) && l.includes(` ${prefer} (`)) : -1;
  const named = exact >= 0 ? exact : prefer ? lines.findIndex((l) => header(l) && l.includes(prefer)) : -1;
  const start = named >= 0 ? named : lines.findIndex(header);
  if (start >= 0) {
    const body: string[] = [lines[start]];
    for (let i = start + 1; i < lines.length; i++) {
      if (RULE.test(lines[i].trim())) {
        if (i > start + 1) break;
        continue;
      }
      body.push(lines[i]);
    }
    return body;
  }
  const tb = lines.findIndex((l) => l.startsWith("Traceback (most recent call last)"));
  const err = lines.findIndex((l, i) => i >= Math.max(tb, 0) && ERROR_LINE.test(l.trim()));
  if (err >= 0) {
    const from = tb >= 0 ? tb : Math.max(0, err - 3);
    return lines.slice(from, err + 1);
  }
  return [];
}

/** A place in the learner's code. */
export interface CodeLine {
  file: string;
  line: number;
}

// A Python frame, a Rust panic, a rustc diagnostic's location.
const PLACES = [/^\s*File "([^"]+)", line (\d+)/, /panicked at ([^\s:]+):(\d+):\d+/, /^\s*--> ([^\s:]+):(\d+):\d+/];

/**
 * The line the failure blames in the learner's own code: in the same failure the summary shows, the last place it
 * names that is a workspace file and not one of the pack's gate files. A traceback's last frame in a test is the
 * test; the last frame in the learner's module is where their code went wrong. Null when the failure names no line of
 * theirs (a test that only compares values, a failure inside the standard library).
 */
export function blamedLine(
  output: string,
  failedPattern: string | undefined,
  files: readonly string[],
  packOwned: ReadonlySet<string>,
  /** The failing test whose block to read, when not the first the run named. */
  test?: string,
): CodeLine | null {
  const lines = output.replace(/\r\n/g, "\n").split("\n");
  const first = test ?? summarizeFailure(output, failedPattern).failedTests[0];
  let blamed: CodeLine | null = null;
  for (const l of firstBlockLines(lines, first)) {
    for (const re of PLACES) {
      const m = re.exec(l);
      if (!m) continue;
      const file = workspaceFile(m[1], files);
      if (file && !packOwned.has(file)) blamed = { file, line: Number(m[2]) };
    }
  }
  return blamed;
}

/** The workspace file a printed path names: the longest workspace path it is or ends with. */
function workspaceFile(path: string, files: readonly string[]): string | null {
  const p = path.replace(/\\/g, "/");
  let best: string | null = null;
  for (const f of files) if ((p === f || p.endsWith(`/${f}`)) && (!best || f.length > best.length)) best = f;
  return best;
}

/** A traceback's absolute paths, shortened: the workspace's to the relative path the learner sees, the bundled
 * interpreter's library to `<python3.15>/`. */
function shortenPaths(line: string): string {
  return line
    .replace(/(["\s(]|^)\/[^"\s]*?\/workspaces\/[^/"\s]+\//g, "$1")
    .replace(/(["\s(]|^)\/[^"\s]*?\/toolchains\/[^"\s]*?\/lib\/(python[\d.]+)\//g, "$1<$2>/");
}

/** At most MAX_EXCERPT lines, keeping the head (what failed) and the tail (why), and no blank edges. */
function trimBlock(block: string[]): string[] {
  const kept = block.filter((l, i) => l.trim() || (i > 0 && i < block.length - 1));
  if (kept.length <= MAX_EXCERPT) return kept;
  return [...kept.slice(0, 2), "…", ...kept.slice(kept.length - (MAX_EXCERPT - 3))];
}

/**
 * The summary with every failing test's own block, error line and blamed line attached (`byTest`), for the panel to
 * choose from. Display only: the summary's own first failure is still the run's first.
 */
export function withTestFailures(
  summary: FailureSummary,
  output: string,
  failedPattern: string | undefined,
  files: readonly string[],
  packOwned: ReadonlySet<string>,
): FailureSummary {
  const lines = output.replace(/\r\n/g, "\n").split("\n");
  const lastError = (from: string[]) =>
    [...from]
      .reverse()
      .find((l) => ERROR_LINE.test(l.trim()))
      ?.trim() ?? null;
  const byTest: Record<string, TestFailure> = {};
  for (const name of summary.failedTests) {
    const excerpt = firstBlock(lines, name).map(shortenPaths);
    byTest[name] = {
      excerpt,
      errorLine: lastError(excerpt) ?? lastError(lines),
      blame: blamedLine(output, failedPattern, files, packOwned, name),
    };
  }
  return { ...summary, byTest };
}

/**
 * The failure re-pointed at the first of `tests` (the tests of the step the learner is on) that failed: its block,
 * its error line, its blamed line, and it first in the failed list. A run that failed none of them, or a summary that
 * kept no per-test blocks, is returned as it was.
 */
export function pointAtTests(
  failure: FailureSummary,
  blame: CodeLine | null,
  tests: readonly string[],
): { failure: FailureSummary; blame: CodeLine | null } {
  const name = tests.find((t) => failure.byTest?.[t]);
  const own = name ? failure.byTest?.[name] : undefined;
  if (!name || !own || failure.failedTests[0] === name) return { failure, blame };
  return {
    failure: {
      ...failure,
      failedTests: [name, ...failure.failedTests.filter((t) => t !== name)],
      excerpt: own.excerpt,
      errorLine: own.errorLine,
    },
    blame: own.blame,
  };
}
