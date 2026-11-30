// The ONE serializer the authoring tools use — the same shape kernelClient.serializeMjsGraph
// builds in the app and flows.rs builds natively. Three copies of this mapping was already one
// too many; the scripts share this one so a golden written here is the shape both kernels are
// asserted against.
import { isEvent, eventName, isError, isDeterministic } from "../../src/prismpath/prismpath.mjs";

export function serializeFlowGraph(graph) {
  const nodes = {};
  for (const [name, node] of Object.entries(graph.nodes)) {
    nodes[name] = {
      instruction: node.instruction,
      edges: node.edges.map(([target, condition]) => ({
        target,
        condition,
        isEvent: isEvent(condition),
        eventName: isEvent(condition) ? eventName(condition) : null,
        isError: isError(condition),
        isDeterministic: isDeterministic(condition),
      })),
    };
  }
  return { name: graph.name, start: graph.start, nodes };
}
