/**
 * Which "Stuck?" cards a finished toolchain command raises: the pack's error map (errors.json) matched against the
 * command's output, through `translateErrors` and its cap.
 *
 * Every command is matched on its stderr, where a compiler or an interpreter writes its diagnostics. The pack's `test`
 * command is also matched on its stdout, after its stderr, when the test runner reports on stdout (the command's
 * `results_stream` is `stdout`, the default). A gate runner that reports on stdout prints the compiler's errors,
 * each failing check's `Expected a line that reads` and a missing Python's message there, so a stderr-only match
 * raised no card during a test run at all. The choice is the test command only, not every command, because the
 * stdout of `run` is the learner's own program talking (a lesson on exceptions prints the name of the error it
 * caught), and a card for text a program printed on purpose would be wrong. For the same reason a test command that
 * declares `results_stream: "both"` (Python's unittest, whose report and tracebacks go to stderr, so its stdout holds
 * only what the learner's code printed) keeps stderr only, and its cards are exactly what they were.
 *
 * A test run counts as failed when it did not pass by the pack's own verdict (`testRunPassed`: its `passed` event, from
 * its `success_pattern`), not only when it exited non-zero: a gate runner can exit 0 and prints `FAILED` instead.
 */
import { translateErrors, type ErrorMap, type ErrorTranslation } from "../../content/errorTranslation";
import { testRunPassed } from "../../portfolio/rollback";
import type { ToolchainManifest } from "../../flows/toolchain";
import { blamedLine, summarizeFailure, withTestFailures, type CodeLine, type FailureSummary } from "./failure";

/** The output a command's cards are matched against: stderr, then a stdout-reporting test command's stdout. */
export function stuckCardText(
  toolchain: ToolchainManifest | null,
  command: string,
  stdout?: string,
  stderr?: string,
): string {
  const spec = toolchain?.commands?.find((c) => c.name === command);
  if (command !== "test" || !spec || spec.results_stream === "both") return stderr ?? "";
  return [stderr ?? "", stdout ?? ""].filter((s) => s.length > 0).join("\n");
}

export function stuckCards(
  toolchain: ToolchainManifest | null,
  command: string,
  success: boolean,
  ctx: { args?: readonly string[]; stdout?: string; stderr?: string },
  map: ErrorMap,
): ErrorTranslation[] {
  return runFailed(toolchain, command, success, ctx)
    ? translateErrors(stuckCardText(toolchain, command, ctx.stdout, ctx.stderr), map)
    : [];
}

/**
 * Whether a finished command failed: it exited non-zero, or it is the pack's `test` command and did not pass by the
 * pack's own verdict (`testRunPassed`). The one judgement the cards and the recorded last run share, so a test
 * run that exits 0 and prints `FAILED` is a failure to both. A Python test run exits 1 when it fails and prints `OK`
 * when it passes, so its verdict is its exit code, as before.
 */
export function runFailed(
  toolchain: ToolchainManifest | null,
  command: string,
  success: boolean,
  ctx: { args?: readonly string[]; stdout?: string; stderr?: string },
): boolean {
  return !success || (command === "test" && toolchain !== null && !testRunPassed(toolchain, success, ctx));
}

/**
 * What the last-run record (`useLastRun`) holds for a finished command: whether it passed by `runFailed`'s verdict,
 * and for a failure its summary and the line of the learner's own code it blames. The Stuck? panel shows its
 * "Your last run" block, and the cards inside it, only for a run recorded as failed.
 */
export function recordedOutcome(
  toolchain: ToolchainManifest | null,
  command: string,
  success: boolean,
  ctx: { args?: readonly string[]; stdout?: string; stderr?: string },
  files: readonly string[],
  owned: ReadonlySet<string>,
): { success: boolean; failure: FailureSummary | null; blame: CodeLine | null } {
  if (!runFailed(toolchain, command, success, ctx)) return { success: true, failure: null, blame: null };
  const pattern = toolchain?.commands?.find((c) => c.name === command)?.failed_artifacts;
  const output = `${ctx.stdout ?? ""}\n${ctx.stderr ?? ""}`;
  const failure = withTestFailures(summarizeFailure(output, pattern), output, pattern, files, owned);
  return { success: false, failure, blame: blamedLine(output, pattern, files, owned) };
}
