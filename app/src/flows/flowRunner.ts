/**
 * Run a LEARNER-authored flow with the shell's own vendored PrismPath kernel.
 *
 * This is the capstone loop: a learner writes a `flow.md` in the
 * workspace, and the shell PARSES + CHECKS + TRACES it — immediate "it works, you built it" feedback,
 * more rewarding than a compile pass because you watch your own flow's path. PrismPath is the one
 * pack that needs no bundled toolchain: its kernel drives the flow through the same `getFlowKernel()`
 * seam the guided path uses — native prismpath-rs in the Tauri shell, the vendored `.mjs` outside it.
 *
 * Gated + dynamically imported like the other kernel seams: a no-kernel build returns null (no
 * runner), and the vendored kernel chunk stays out of that bundle.
 */

import { getFlowKernel, type KernelGraph, type KernelEdge } from "./kernelClient";

export interface FlowAnalysis {
  /** Did the kernel PARSE it? A syntax error sets this false and fills `error`. */
  valid: boolean;
  error?: string;
  nodeCount?: number;
  start?: string;
  /** Nodes with no outgoing edges — where the flow can end. */
  terminals?: string[];
  /** True when the flow needs no model to run — the floor-tier contract (portabilityViolations empty). */
  portable?: boolean;
  violations?: { node: string; target: string; condition: string }[];
  /**
   * A traced event path from `start`: at each node, follow the first `on event` edge to its target
   * (the same `eventTarget` the guided path uses) until a terminal or a repeat. "If each awaited
   * event fires, your flow walks this." Empty beyond `[start]` when the start node has no event edge.
   */
  path?: string[];
}

/**
 * Parse, check, and trace a flow with the shell's active kernel — native prismpath-rs in the Tauri
 * shell, the vendored `.mjs` elsewhere — via the same `getFlowKernel()` seam the guided path uses.
 * The FlowLab must NOT import `prismpath.mjs` directly: that module statically imports `node:crypto`
 * (for a registry hash the runner never calls), which the Tauri webview cannot resolve, so a direct
 * import threw the moment a learner pressed Run. The native kernel already returns pre-classified
 * edges (isEvent / isError / isDeterministic), so portability and the trace are computed here with no
 * condition-string parsing. Returns null only when no kernel is built in; a malformed flow returns
 * `{valid:false, error}` — a RESULT, not null.
 */
function validateGraphStructure(graph: KernelGraph): { valid: boolean; error?: string } {
  // The parser is lenient (it rarely throws), so validity is a real check, not "parse didn't crash":
  // a flow needs nodes and a start that exists. This is the feedback a learner actually needs.
  const nodeNames = Object.keys(graph.nodes);
  if (nodeNames.length === 0) {
    return {
      valid: false,
      error: "no steps found — a flow needs `## node` sections with `-> target: on event X` edges",
    };
  }
  if (!graph.start || !(graph.start in graph.nodes)) {
    return {
      valid: false,
      error: `the start step '${graph.start || "(none)"}' is not defined — set \`start:\` in the frontmatter to a \`## node\``,
    };
  }
  return { valid: true };
}

function validateEdgeTargets(graph: KernelGraph): { valid: boolean; error?: string } {
  // A common authoring mistake: an edge whose target is not a defined step. The forward trace would
  // silently stop there; a named error is the feedback the learner actually needs.
  for (const name of Object.keys(graph.nodes)) {
    for (const edge of graph.nodes[name].edges) {
      if (!(edge.target in graph.nodes)) {
        return {
          valid: false,
          error: `the step '${name}' points to '${edge.target}', which is not a defined step — add a \`## ${edge.target}\` section, or fix the edge's target`,
        };
      }
    }
  }
  return { valid: true };
}

function computePortabilityViolations(graph: KernelGraph) {
  // Portability = the floor-tier contract: a SEMANTIC edge (natural language, model-routed) is the
  // one tier that needs a model. Edges arrive pre-classified, so a semantic edge is simply one that
  // is none of event / error / deterministic — no condition-string interpretation here.
  const violations: { node: string; target: string; condition: string }[] = [];
  for (const name of Object.keys(graph.nodes)) {
    for (const edge of graph.nodes[name].edges) {
      if (!edge.isEvent && !edge.isError && !edge.isDeterministic) {
        violations.push({
          node: name,
          target: edge.target,
          condition: edge.condition,
        });
      }
    }
  }
  return violations;
}

function traceEventPath(graph: KernelGraph): string[] {
  // Trace the forward event path from start: at each node follow the FIRST event edge to its target
  // (the same first-match the kernel's eventTarget uses), stopping at a terminal or a revisit so a
  // re-run loop can't spin forever.
  const path: string[] = [graph.start];
  const seen = new Set<string>();
  let node: string | undefined = graph.start;
  while (node && !seen.has(node)) {
    seen.add(node);
    const edges: KernelEdge[] = graph.nodes[node]?.edges ?? [];
    const eventEdge = edges.find((e) => e.isEvent);
    if (!eventEdge) break;
    path.push(eventEdge.target);
    node = eventEdge.target;
  }
  return path;
}

export async function analyzeFlow(flowText: string): Promise<FlowAnalysis | null> {
  if (import.meta.env.VITE_JOURNEYMAN_NO_KERNEL) return null;
  const kernel = await getFlowKernel();
  if (!kernel) return null;

  let graph: KernelGraph;
  try {
    graph = await kernel.loadGraph(flowText);
  } catch (e) {
    return { valid: false, error: (e as Error)?.message ?? String(e) };
  }

  const structure = validateGraphStructure(graph);
  if (!structure.valid) return { valid: false, error: structure.error };

  const targets = validateEdgeTargets(graph);
  if (!targets.valid) return { valid: false, error: targets.error };

  const violations = computePortabilityViolations(graph);
  const nodeNames = Object.keys(graph.nodes);
  const terminals = nodeNames.filter((n) => graph.nodes[n].edges.length === 0);
  const path = traceEventPath(graph);

  return {
    valid: true,
    nodeCount: nodeNames.length,
    start: graph.start,
    terminals,
    portable: violations.length === 0,
    violations,
    path,
  };
}
