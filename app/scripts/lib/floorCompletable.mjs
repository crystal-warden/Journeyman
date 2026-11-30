// Floor-tier completability — a validator check, extracted pure so it is provable.
//
// The mentor (an LLM) is a higher-tier ENRICHMENT, never the only way forward. The floor tier — a
// model-less device, the tier the product is built to run well on — must be able to FINISH every
// lesson using only events it can actually produce: reading, quizzes, flow authoring, toolchain
// runs. An `on event mentor_replied` edge needs the model, so a lesson whose only route from `start`
// to a terminal step passes through one is not floor-completable — its first-touch would strand a
// floor learner. (Detours are optional side-trips that never reach a terminal, so it is irrelevant
// whether they are traversable here.)
//
// Pure function of the serialized graph + start, so `floorCompletable.test.ts` proves it against the
// real kernel with no placed pack, corpus, or process.
//
// @param {{ nodes: Record<string, { edges: { isEvent: boolean, eventName: string|null, target: string }[] }> }} serialized
//   a graph from `serializeFlowGraph(parse(text))`
// @param {string} start  the flow's start node (graph.start)
// @param {Set<string>} mentorOnlyEvents  event names a floor device cannot produce (e.g. mentor_replied)
// @returns {string[]} one problem string if no terminal is floor-reachable, else empty
export function floorCompletable(serialized, start, mentorOnlyEvents) {
  const reachable = new Set();
  const queue = [start];
  while (queue.length) {
    const node = queue.shift();
    if (reachable.has(node) || !(node in serialized.nodes)) continue;
    reachable.add(node);
    for (const edge of serialized.nodes[node]?.edges ?? []) {
      if (edge.isEvent && mentorOnlyEvents.has(edge.eventName)) continue; // needs the model
      queue.push(edge.target);
    }
  }
  const canEnd = [...reachable].some((n) => (serialized.nodes[n]?.edges ?? []).length === 0);
  return canEnd
    ? []
    : [
        "no floor-completable path — every route to a terminal needs the mentor " +
          "(on event mentor_replied), but the floor tier has no model. Make the required spine " +
          "advance on a deterministic event (a quiz, a flow, a toolchain run) and keep the mentor " +
          "as optional enrichment — an invitation, not a gate.",
      ];
}
