import OBSERVABLE_EVENTS_JSON from "./observable_events.json";
import { toolchainCommand, toolchainEvents, type ToolchainManifest } from "./toolchain";

/**
 * The flow-event vocabulary: every event a lesson may await, and where each one comes from.
 *
 * A flow event is an OBSERVATION — the app watched something happen — never a claim. The previous
 * design let a ticked checkbox emit whatever the current step was waiting for, which turned every
 * `flow_step` ledger record downstream of it into a self-report wearing an observation's clothes.
 * This module is the repair: the only functions that produce flow events map from real outcomes
 * (a cargo exit status, a mentor reply that actually rendered), and the vocabulary itself is
 * closed — a lesson document awaiting an event outside this list is awaiting something the app
 * can never truthfully deliver, and the flow validator refuses it.
 *
 * The list lives in `observable_events.json` rather than here so the Node-side authoring gate
 * (scripts/validate_flows.mjs) reads the very same bytes — two copies of a vocabulary is how a
 * lesson comes to await an event nobody emits.
 */
export const OBSERVABLE_EVENTS: readonly string[] = OBSERVABLE_EVENTS_JSON;

/**
 * The full accepted vocabulary for a given pack: the toolchain-agnostic core (mentor_replied,
 * quiz_graded, detour_done, flow_*, and — until Stage 4 relocates them — the built-in cargo verbs)
 * UNIONED with the active toolchain's declared events. The runtime emitter and the authoring
 * validator both read this, so a pack that declares its own toolchain (bundled Python) may await
 * its own verbs without the shell enumerating them — the same seam the `*_detour` exemption opens.
 */
export function observableEventsFor(spec: ToolchainManifest | null): readonly string[] {
  if (!spec) return OBSERVABLE_EVENTS;
  return [...new Set([...OBSERVABLE_EVENTS, ...toolchainEvents(spec)])];
}

/**
 * The flow events a finished toolchain command truthfully supports, in delivery order — read from
 * the command's DECLARED event map, not synthesized from its name.
 *
 * The `rerun` event is delivered FIRST: a lesson parked on an error-reading step routes back to its
 * compile/run/test step on the rerun, and the outcome event then applies from there — so one real
 * run drives the `read_error -> retry_step -> outcome` two-hop in a single delivery. At any step
 * without a rerun edge the kernel ignores it, so the ordering costs nothing. A single-outcome
 * command (cargo add) declares only `ok`/`failed` — retrying an add IS another add, so the outcome
 * alone is the observation.
 */
/** What an invocation actually did, beyond its exit code — the inputs to artifact/result correlation. */
export interface OutcomeContext {
  /** The command's positional args (`prismpath run chargeback.md` ⇒ ["chargeback.md"]). The first
   *  path-like arg becomes the ARTIFACT, so a lesson can require the specific file it named. */
  args?: readonly string[];
  /** The command's stdout, read against a command's `success_pattern` to tell "exited 0" from
   *  "reached the expected terminal result" (a PrismPath `run` can exit 0 while stopped "stuck"). */
  stdout?: string;
  /** The command's stderr, read with stdout when the command declares `results_stream: "both"`. */
  stderr?: string;
}

// A file the command acted on: a PrismPath flow (.md, .json) or a Python script (.py).
const ARTIFACT_RE = /\.(md|json|py)$/i;

/** The file a command acted on, for artifact-qualified events: its first path-like positional arg, written the way a
 *  lesson names it: forward slashes, and no leading `./` (PowerShell's tab completion types `.\triage.py`). */
function artifactOf(args?: readonly string[]): string | undefined {
  const arg = args?.find((a) => ARTIFACT_RE.test(a) && !a.startsWith("-"));
  return arg?.replace(/\\/g, "/").replace(/^(\.\/)+/, "");
}

export function toolchainOutcomeEvents(
  spec: ToolchainManifest,
  command: string,
  success: boolean,
  ctx: OutcomeContext = {},
): string[] {
  const cmd = toolchainCommand(spec, command);
  if (!cmd) return [];
  const e = cmd.events;
  // A declared success_pattern distinguishes "exited 0" from "reached the expected terminal": when the
  // process exits 0 but stdout does not match, the outcome is `incomplete`, not `passed`.
  // The text the command's results are read from: stdout, or stdout and stderr together for a command
  // that writes its per-test lines to stderr (`results_stream: "both"`, Python's unittest).
  const text =
    cmd.results_stream === "both" && ctx.stdout !== undefined ? `${ctx.stdout}\n${ctx.stderr ?? ""}` : ctx.stdout;
  const reached = !cmd.success_pattern || text === undefined ? true : new RegExp(cmd.success_pattern, "m").test(text);
  const base: string[] = [];
  if (success && reached && e.ok) {
    // A single-outcome command (e.g. cargo add): the outcome alone is the observation.
    base.push(e.ok);
  } else {
    // rerun FIRST so a `read_error → retry → outcome` two-hop lands in one delivery, then the outcome:
    // passed (reached the terminal), incomplete (exit 0 but not reached, e.g. stuck), or failed.
    if (e.rerun) base.push(e.rerun);
    const outcome = !success ? e.failed : reached ? e.passed : (e.incomplete ?? e.failed);
    if (outcome) base.push(outcome);
  }
  // Artifact qualification: also emit `<event>@<artifact>` so a lesson can require the SPECIFIC file
  // it named. Running an unrelated flow emits `<event>@<other>`, which does not match, so the step
  // stays incomplete. The bare event is emitted too, for lessons that do not need the correlation.
  const artifact = artifactOf(ctx.args);
  const out = artifact ? [...base, ...base.map((ev) => `${ev}@${artifact}`)] : [...base];
  // Named results read from the output: `<passed>@<name>` for each result that passed, and `<failed>@<name>`
  // for each that failed (red-first: a lesson waits for the learner's own new test to fail).
  for (const [pattern, verb] of [
    [cmd.stdout_artifacts, e.passed],
    [cmd.failed_artifacts, e.failed],
  ] as const) {
    if (!pattern || !text || !verb) continue;
    for (const m of text.matchAll(new RegExp(pattern, "gm"))) {
      const ev = m[1] ? `${verb}@${m[1]}` : null;
      if (ev && !out.includes(ev)) out.push(ev);
    }
  }
  return out;
}

/**
 * Deliver one finished command's outcome to the flow, most specific observation first.
 *
 * Order: the `rerun` hop; then every named result (`cargo_test_passed@<gate>`), repeated until none
 * advances, so a learner who is ahead moves through each step whose own test passed whatever order
 * cargo printed them in; then the bare outcome and its artifact forms. When a named result moved the
 * step and the run as a whole FAILED, the bare failure is not delivered: it belongs to a later step's
 * test, and delivering it would route the learner who just passed this step's test to an
 * error-reading step (13.3's review was unreachable this way: the reconcile gate passed, the review
 * gate still failed, and `cargo_test_failed` landed first). A whole run that passed is still
 * delivered, so a step that waits for the full suite advances in the same run.
 */
/** The marker of a run's "every test it passed" event: `<passed>@all:<name>,<name>,...`. */
export const ALL_OF = "all:";

/**
 * The event a step awaits that this all-of event satisfies: an awaited `<prefix>@a+b+c` whose every name is among the
 * run's passed names, or null. A step that waits on one test, `<prefix>@a`, is met by the named event itself.
 */
export function resolveAllOf(event: string, awaiting: readonly string[]): string | null {
  const at = event.indexOf(`@${ALL_OF}`);
  if (at < 0) return null;
  const prefix = event.slice(0, at);
  const passed = new Set(event.slice(at + 1 + ALL_OF.length).split(","));
  for (const awaited of awaiting) {
    if (!awaited.startsWith(`${prefix}@`) || !awaited.includes("+")) continue;
    const names = awaited.slice(prefix.length + 1).split("+");
    if (names.every((n) => passed.has(n))) return awaited;
  }
  return null;
}

export async function deliverOutcome(
  emit: (event: string) => Promise<string | null>,
  spec: ToolchainManifest,
  command: string,
  success: boolean,
  ctx: OutcomeContext = {},
): Promise<string[]> {
  const events = toolchainOutcomeEvents(spec, command, success, ctx);
  const declared = toolchainCommand(spec, command)?.events ?? {};
  // Named results, passed or failed, are the most specific observations and go first.
  const named = events.filter(
    (e) =>
      ((declared.passed && e.startsWith(`${declared.passed}@`)) ||
        (declared.failed && e.startsWith(`${declared.failed}@`))) &&
      !ARTIFACT_RE.test(e),
  );
  const advanced: string[] = [];
  const deliver = async (event: string) => {
    const step = await emit(event);
    if (step) advanced.push(step);
    return step !== null;
  };
  if (declared.rerun && events.includes(declared.rerun)) await deliver(declared.rerun);
  // Named results may arrive in another order than the steps wait for them, so they are offered again in
  // rounds; but each one moves the flow at most once. One run's failure is one observation: re-offering a
  // `failed@` that already moved a step took a red-first lesson straight past its "red, then green" step
  // (2026-10-13, seen in lib-unittest).
  let movedByName = false;
  // Every test this run passed, in one event: a step that waits on several tests, `passed@a+b`, moves only on a run
  // that passed all of them (the flow resolves it in handleEmitFlow). It may move more than one step in a row, so it
  // is offered again until it moves nothing.
  const passedNames = declared.passed
    ? named.filter((e) => e.startsWith(`${declared.passed}@`)).map((e) => e.slice(declared.passed!.length + 1))
    : [];
  const allPassed =
    declared.passed && passedNames.length > 0 ? `${declared.passed}@${ALL_OF}${passedNames.join(",")}` : null;
  const pending = [...named];
  while (pending.length > 0) {
    let moved = false;
    for (const event of [...pending]) {
      if (await deliver(event)) {
        pending.splice(pending.indexOf(event), 1);
        moved = true;
      }
    }
    if (!moved) break;
    movedByName = true;
  }
  if (allPassed) {
    while (await deliver(allPassed)) movedByName = true;
  }
  if (movedByName && !success) return advanced;
  for (const event of events) {
    if (event !== declared.rerun && !named.includes(event)) await deliver(event);
  }
  return advanced;
}

/**
 * Whether the lesson the panel shows has started: its files are in the workspace (`deliveredLesson`, which waits for
 * the learner to reach the lesson's page). Until then the workspace still holds the lesson before it, so a run tells
 * the lesson nothing about its own work, and `label` names it for the hint.
 */
export interface LessonStart {
  started: boolean;
  label?: string;
}

/** The terminal's line for the pack's test command run before the lesson has started. Learner prose, so no colons. */
export function lessonNotStartedHint(label?: string): string {
  const which = label ? `Your lesson ${label}` : "Your lesson";
  return `${which} has not started yet, so this run does not count toward it. It starts when you open its page. Open its page first and then run the tests again.`;
}

/**
 * `deliverOutcome` for the lesson the panel shows, once it has started. Before that (its page not opened, its files not
 * delivered) no outcome reaches its flow, whatever the run printed: a test run then ran the earlier lesson's files or
 * none ("NO TESTS RAN", a missing gate file), and moved the new lesson to an error step it had not reached (seen twice in
 * 2026-11). A run of the pack's test command in that state gets the hint instead.
 */
export async function deliverOutcomeToLesson(
  emit: (event: string) => Promise<string | null>,
  spec: ToolchainManifest,
  command: string,
  success: boolean,
  ctx: OutcomeContext,
  lesson: LessonStart,
): Promise<{ advanced: string[]; hint: string | null }> {
  if (!lesson.started) return { advanced: [], hint: command === "test" ? lessonNotStartedHint(lesson.label) : null };
  return { advanced: await deliverOutcome(emit, spec, command, success, ctx), hint: null };
}

/** The debugger stopped at a breakpoint or after a step: `debug_stopped`, `@<file>`, `@<file>:<line>`. */
export const DEBUG_STOPPED = "debug_stopped";
/** The debugger stopped at a breakpoint, not after a step: `debug_breakpoint_hit`, `@<file>`, `@<file>:<line>`. */
export const DEBUG_BREAKPOINT_HIT = "debug_breakpoint_hit";

/**
 * The flow events one debugger stop supports, most specific first, so a lesson can teach the debugger by waiting on
 * it ("a breakpoint was hit in `totals.py`"). The file is named by its basename, as a lesson names it, whichever
 * debugger reported it: jmdebug gives a workspace path, lldb-dap an absolute one. A stop at a breakpoint is also a
 * stop; a step is not a breakpoint hit. With no breakpoint set the Python debugger stops on the program's first line
 * as a step, which is why a lesson that asks for a breakpoint waits on `debug_breakpoint_hit`. A pause for an
 * uncaught exception, on entry, or on request is neither, and emits nothing.
 */
export function debugStopEvents(stop: {
  reason?: string | null;
  file?: string | null;
  line?: number | null;
}): string[] {
  const reason = (stop.reason ?? "").toLowerCase();
  // DAP names its kinds "breakpoint", "function breakpoint", "data breakpoint"; jmdebug says "breakpoint" and "step".
  const breakpoint = reason.includes("breakpoint");
  if (!breakpoint && reason !== "step") return [];
  const base = stop.file?.replace(/\\/g, "/").split("/").pop() || null;
  const forms = (verb: string) => [
    ...(base && stop.line ? [`${verb}@${base}:${stop.line}`] : []),
    ...(base ? [`${verb}@${base}`] : []),
    verb,
  ];
  return [...(breakpoint ? forms(DEBUG_BREAKPOINT_HIT) : []), ...forms(DEBUG_STOPPED)];
}

/**
 * Deliver one observation's events in order until one moves the flow, and return the step it moved, or null. One
 * debugger stop is one observation: delivering all its forms would let a single stop walk a lesson through a step
 * that waits on `debug_stopped@totals.py` and on through the next, which waits on `debug_stopped`.
 */
export async function deliverFirst(
  emit: (event: string) => Promise<string | null>,
  events: readonly string[],
): Promise<string | null> {
  for (const event of events) {
    const step = await emit(event);
    if (step) return step;
  }
  return null;
}

/**
 * Deliver a sequence of events to a flow, in order, and report which steps actually advanced.
 *
 * Each emit is awaited before the next so a multi-event delivery (rerun, then outcome) routes
 * from the position the previous event produced. Events the flow ignores simply advance nothing;
 * only real advances are returned, because only real advances belong in the ledger.
 */
export async function deliverAll(
  emit: (event: string) => Promise<string | null>,
  events: readonly string[],
): Promise<string[]> {
  const advanced: string[] = [];
  for (const event of events) {
    const step = await emit(event);
    if (step) advanced.push(step);
  }
  return advanced;
}
