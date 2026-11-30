import type { ToolchainManifest } from "../../flows/toolchain";
import { typedCommand } from "../terminal/terminalRunner";

/**
 * What the current step waits for, in the learner's words. The lesson flow advances only on events the app
 * observes (a run's result, a graded question set); the Now card says which, so a run that does not count is no
 * longer a mystery. Events the toolchain's commands declare are described by the
 * command as the learner types it; the few the shell itself emits have fixed sentences; anything else gets a plain
 * sentence, never the event's own id.
 */
export function describeAwaited(
  event: string,
  toolchain: ToolchainManifest | null | undefined,
  stepCmds: readonly string[] = [],
): string {
  const [name, artifact] = splitEvent(event);
  if (name === "quiz_set_complete") return "you finish the question set";
  if (name === "quiz_graded") return "you answer a question";
  if (name === "debug_breakpoint_hit" || name === "debug_stopped") {
    // `totals.py` or `totals.py:12` (observedEvents `debugStopEvents`).
    const m = artifact ? /^(.*?)(?::(\d+))?$/.exec(artifact) : null;
    const where = m ? (m[2] ? `at line ${m[2]} of \`${m[1]}\`` : `in \`${m[1]}\``) : null;
    if (name === "debug_breakpoint_hit")
      return where ? `the debugger stops at a breakpoint ${where}` : "the debugger stops at a breakpoint";
    return where ? `the debugger stops ${where}` : "the debugger stops at a breakpoint or a step";
  }
  const setup = SETUP_EVENT_TEXT[name];
  if (setup) return setup;
  if (toolchain?.entry_event && name === toolchain.entry_event) {
    return toolchain.entry_file ? `you open \`${toolchain.entry_file}\`` : "you open the lesson's file";
  }
  for (const c of toolchain?.commands ?? []) {
    const ev = c.events ?? {};
    const outcome = (Object.keys(ev) as (keyof typeof ev)[]).find((k) => ev[k] === name);
    if (!outcome) continue;
    const typed = asTyped(toolchain, c, stepCmds);
    const ofTest = artifact ? testLabel(artifact) : null;
    switch (outcome) {
      case "rerun":
        return `you run \`${typed}\` again`;
      case "failed":
        if (isProgramRun(c)) return `\`${typed}\` stops with an error`;
        return ofTest ? `\`${typed}\` runs and ${ofTest} fails` : `\`${typed}\` runs and fails`;
      case "ok":
        return `\`${typed}\` finds no errors`;
      default:
        if (isProgramRun(c)) return `\`${typed}\` runs without an error`;
        return ofTest ? `\`${typed}\` runs and ${ofTest} passes` : `\`${typed}\` runs and passes`;
    }
  }
  // A raw event id is the app's bookkeeping, never a learner's sentence.
  return "you finish what this step asks";
}

/** The version checks the terminal's setup verbs observe (terminalRunner), in the command as typed. */
const SETUP_EVENT_TEXT: Readonly<Record<string, string>> = {
  python_version_checked: "you run `python --version`",
  rustc_version_checked: "you run `rustc --version`",
  cargo_version_checked: "you run `cargo --version`",
  rustup_install_invoked: "you run the rustup installer",
};

/** All of a step's awaited events as one line: "`python -m unittest` runs and fails, or …". Repeats are dropped. */
export function describeAwaiting(
  events: readonly string[],
  toolchain: ToolchainManifest | null | undefined,
  stepCmds: readonly string[] = [],
): string {
  const parts = [...new Set(events.map((e) => describeAwaited(e, toolchain, stepCmds)))];
  return parts.join(", or ");
}

type Command = NonNullable<ToolchainManifest["commands"]>[number];

/** A command that runs the learner's own program (`python FILE`): its program, no leading arguments of its own. */
function isProgramRun(c: Command): boolean {
  return !!c.program && !c.match_args?.length && !!c.passthrough_args;
}

/**
 * The command as typed. A program run is named by the run the step asks for (`python triage.py`), or the
 * toolchain's entry file; `python` alone would read as the interactive interpreter.
 */
function asTyped(toolchain: ToolchainManifest | null | undefined, c: Command, stepCmds: readonly string[]): string {
  const typed = typedCommand(toolchain?.binary, c);
  if (!isProgramRun(c)) return typed;
  const others = (toolchain?.commands ?? []).filter((o) => o !== c && o.match_args?.length);
  const heads = [c.program, ...(c.aliases ?? [])];
  const own = stepCmds.find((cmd) => {
    const [head, ...rest] = cmd.split(/\s+/);
    return heads.includes(head) && !others.some((o) => o.match_args!.every((a, i) => rest[i] === a));
  });
  if (own) return own;
  return toolchain?.entry_file ? `${typed} ${toolchain.entry_file}` : typed;
}

function splitEvent(event: string): [string, string | undefined] {
  const at = event.indexOf("@");
  return at < 0 ? [event, undefined] : [event.slice(0, at), event.slice(at + 1)];
}

/** A named result: a test module (`tests.test_capa`) or one test (`test_gate_x`, `gate_ch03_x`). */
function testLabel(artifact: string): string {
  if (/^tests?\.\w+$/.test(artifact)) return `a test in \`${artifact.replace(/\./g, "/")}.py\``;
  return `\`${artifact}\``;
}

/**
 * The commands a step's text asks for: inline code that starts with the toolchain's program, as the learner
 * would type it (`python -m unittest`, `cargo test`). Placeholders and bare words are left out.
 */
export function stepCommands(text: string, toolchain: ToolchainManifest | null | undefined): string[] {
  const heads = new Set<string>();
  if (toolchain?.binary) heads.add(toolchain.binary);
  for (const c of toolchain?.commands ?? []) {
    if (c.program) heads.add(c.program);
    for (const a of c.aliases ?? []) heads.add(a);
  }
  const found: string[] = [];
  for (const m of text.matchAll(/`([^`\n]+)`/g)) {
    const cmd = m[1].trim();
    const head = cmd.split(/\s+/)[0];
    if (!heads.has(head) || !/\s/.test(cmd)) continue;
    if (/[<>[\]{}]|\.\.\./.test(cmd)) continue;
    if (!found.includes(cmd)) found.push(cmd);
  }
  return found;
}

/**
 * The one sentence of a step to show first: the paragraph that holds its first command, or else the task's first
 * paragraph. Story, code blocks and the "This lesson." summary stay in the full step.
 */
export function stepInstruction(text: string, toolchain: ToolchainManifest | null | undefined): string {
  const paras = text
    .replace(/```[\s\S]*?```/g, "")
    .split(/\n\s*\n/)
    .map((p) => p.trim().replace(/\s*\n\s*/g, " "))
    .filter((p) => p && !p.startsWith("**This lesson.**") && !p.startsWith("->"));
  const cmds = stepCommands(text, toolchain);
  const withCmd = cmds.length ? paras.find((p) => p.includes(`\`${cmds[0]}\``)) : undefined;
  return withCmd ?? paras[paras.length - 1] ?? "";
}
