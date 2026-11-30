import type { KernelGraph } from "./kernelClient";

/**
 * The Guided Path's logic, as pure functions over the serialized flow graph.
 *
 * Nothing here knows what step 2 is or what follows it — the steps, their prose, and every
 * transition come from `guided_path.md`. Changing the curriculum means editing Markdown, not
 * TypeScript.
 *
 * Nothing here interprets a condition string, either. These helpers are DISPLAY logic over a
 * graph whose edges arrive already classified by whichever certified kernel parsed it (native
 * prismpath-rs in the shell, the vendored `.mjs` elsewhere — see `kernelClient.ts`). Routing
 * decisions (`advance`) go back through that kernel; this file never gets a vote.
 */

export interface FlowStep {
  id: string;
  /** Title from the step's leading `**…**` line, falling back to a humanised id. */
  title: string;
  /** Prose from the flow document, minus that title line. */
  body: string;
  /** Events that would advance this step. */
  awaiting: string[];
  /**
   * The event of the step's first edge: the move the lesson expects (see `mainPath`). The others are recovery
   * routes and lenient shortcuts, which still advance but are not listed to the learner.
   */
  expected: string | null;
  visited: boolean;
  current: boolean;
  /** On the lesson's main path (see `mainPath`); a detour such as "read the failure" is not. */
  main: boolean;
  /**
   * For a recovery step (`read_error`, `read_error_<id>`, or a `*_detour`), the requirement it returns to (see
   * `returnTarget`); null for every other step. While the flow sits on the recovery step, that requirement is the
   * one being worked on, not one done.
   */
  returnsTo: string | null;
}

/** Split a node's instruction into its bold title line and the remaining prose. */
export function splitInstruction(instruction: string, id: string): { title: string; body: string } {
  const text = (instruction || "").trim();
  const match = text.match(/^\*\*(.+?)\*\*\s*/);
  if (match) {
    return { title: match[1].trim(), body: text.slice(match[0].length).trim() };
  }
  const humanised = id.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return { title: humanised, body: text };
}

/**
 * Order steps for display by walking the graph from `start`, so the checklist reads in lesson
 * order rather than object-key order. Recovery branches (e.g. read_error) follow the step that
 * can route into them.
 */
export function displayOrder(graph: KernelGraph): string[] {
  const order: string[] = [];
  const ends: string[] = [];
  const seen = new Set<string>();
  const queue = [graph.start];
  while (queue.length) {
    const node = queue.shift();
    if (!node || seen.has(node)) continue;
    seen.add(node);
    // A step with no way out is where the lesson ends, so it reads last, even when an early step can jump
    // straight to it (every Python lesson's brief completes on a passing run), or "You have finished
    // Act II." would be listed second).
    if ((graph.nodes[node]?.edges ?? []).length === 0) ends.push(node);
    else order.push(node);
    for (const edge of graph.nodes[node]?.edges ?? []) {
      if (!seen.has(edge.target)) queue.push(edge.target);
    }
  }
  return [...order, ...ends];
}

/**
 * The lesson's main path: from `start`, each step's FIRST edge, until a step with no way out. Lessons list the
 * expected route first (`brief -> write`, `write -> complete`) and recovery routes after it, so what this walk
 * leaves out is a detour ("read the failure", "no test yet"), shown only when the learner is on it or was.
 */
export function mainPath(graph: KernelGraph): string[] {
  const path: string[] = [];
  let node: string | undefined = graph.start;
  while (node && !path.includes(node) && graph.nodes[node]) {
    path.push(node);
    node = graph.nodes[node].edges[0]?.target;
  }
  return path;
}

/** The events that would advance a given step — the KERNEL's classification, not a regex here. */
export function awaitingEvents(graph: KernelGraph, node: string): string[] {
  return (graph.nodes[node]?.edges ?? [])
    .filter((edge) => edge.isEvent && edge.eventName !== null)
    .map((edge) => edge.eventName as string);
}

/** The event of a step's first evented edge: the move its lesson expects, the others being detours and shortcuts. */
export function expectedEvent(graph: KernelGraph, node: string): string | null {
  return awaitingEvents(graph, node)[0] ?? null;
}

/**
 * The named tests the current requirement waits on, in the order its move names them: `python_test_passed@a+b` is
 * `a` and `b`. While the flow sits on a recovery step (the failure's reading), it is the requirement it returns to
 * that counts. Empty when the step waits on no named test. A failed run shows these tests' failures first, so the
 * learner reads the failure of the step they are on, not of one the lesson has not asked for yet.
 */
export function stepGateTests(steps: readonly Pick<FlowStep, "id" | "expected" | "current" | "returnsTo">[]): string[] {
  const here = steps.find((s) => s.current);
  const target = here?.returnsTo ? (steps.find((s) => s.id === here.returnsTo) ?? here) : here;
  const at = target?.expected?.indexOf("@") ?? -1;
  if (!target?.expected || at < 0 || !/_passed@/.test(target.expected)) return [];
  const names = target.expected.slice(at + 1).replace(/^all:/, "");
  return names.split(/[+,]/).filter(Boolean);
}

/** A step that routes back to a requirement after a failure: `read_error`, `read_error_<id>`, or a `*_detour`. */
export function isRecoveryStep(id: string): boolean {
  return id === "read_error" || id.startsWith("read_error_") || id.endsWith("_detour");
}

/**
 * The requirement a recovery step returns to: the target of its `python_test_rerun` edge, or for `read_error_<id>`
 * the step `<id>` when the flow has one. Null for a step that is not a recovery step or names no way back. Each
 * requirement's failure reads its own `read_error_<step>` (plain `read_error` for the last), whose rerun goes back
 * to the requirement, so while the error shows the requirement is the current one: its named test failed.
 */
export function returnTarget(graph: KernelGraph, id: string): string | null {
  if (!isRecoveryStep(id)) return null;
  const rerun = (graph.nodes[id]?.edges ?? []).find(
    (edge) =>
      edge.isEvent && (edge.eventName === "python_test_rerun" || edge.eventName?.startsWith("python_test_rerun@")),
  );
  if (rerun && graph.nodes[rerun.target]) return rerun.target;
  const named = id.startsWith("read_error_") ? id.slice("read_error_".length) : null;
  return named && graph.nodes[named] ? named : null;
}

/** Build the renderable checklist for a given position in the flow. */
export function stepsFor(graph: KernelGraph, current: string, visited: readonly string[]): FlowStep[] {
  const main = new Set(mainPath(graph));
  return displayOrder(graph).map((id) => {
    const { title, body } = splitInstruction(graph.nodes[id]?.instruction ?? "", id);
    return {
      id,
      title,
      body,
      awaiting: awaitingEvents(graph, id),
      expected: expectedEvent(graph, id),
      visited: visited.includes(id),
      current: id === current,
      main: main.has(id),
      returnsTo: returnTarget(graph, id),
    };
  });
}

/** True once a step has no outgoing transitions. */
export function isTerminal(graph: KernelGraph, node: string): boolean {
  return (graph.nodes[node]?.edges ?? []).length === 0;
}
