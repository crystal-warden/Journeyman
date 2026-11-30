// Event-tier first-match shadowing — a validator check, extracted pure so it is provable.
//
// Event edges resume on a delivered signal, first-match-wins by event name (the engine's
// `eventTarget` returns the FIRST `on event <name>` edge on a node). Two edges on one node awaiting
// the SAME event therefore make the second unreachable dead prose — the same first-match hazard a
// deterministic catch-all or a bare `on error` creates, one tier over.
//
// This mirrors PrismPath's reference check, `_check_event_shadowing` in `prismpath/analysis.py`, so
// the shell's lesson validator and the Python analyzer agree on the rule rather than drifting; the
// cross-kernel comparison first surfaced it in ch12-05. It is a pure
// function of the serialized graph, so `shadowedEventEdges.test.ts` proves it against the real kernel
// with no placed pack, corpus, or process.
//
// @param {{ nodes: Record<string, { edges: { isEvent: boolean, eventName: string|null, target: string }[] }> }} serialized
//   a graph from `serializeFlowGraph(parse(text))`
// @returns {string[]} one problem string per shadowed edge, in node then document order
export function shadowedEventEdges(serialized) {
  const problems = [];
  for (const [name, node] of Object.entries(serialized.nodes)) {
    const eventsSeen = new Set();
    for (const edge of node.edges) {
      if (edge.isEvent && edge.eventName !== null) {
        if (eventsSeen.has(edge.eventName)) {
          problems.push(`[${name}] awaits "${edge.eventName}" on more than one edge — the second is unreachable`);
        }
        eventsSeen.add(edge.eventName);
      }
    }
  }
  return problems;
}
