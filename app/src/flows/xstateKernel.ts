/**
 * An XState implementation of Journeyman's FlowKernel — the "closest-paradigm" alternate kernel.
 *
 * Where LangGraph is an autonomous multi-step agent framework that must be ADAPTED to single-step
 * external-event delivery, a Journeyman lesson IS a statechart:
 * `advance(current, event)` is exactly `actor.send(event)` → transition. XState is a mature
 * event-driven state-machine library, so it drives the lessons in its NATIVE model — and, being
 * TypeScript, it runs right here in the webview as a real selectable kernel, no sidecar.
 *
 * This is the pluggability proof: the same lesson docs, a different kernel, behind the same
 * interface (kernelClient.ts). It has an INDEPENDENT parser (it does not reuse PrismPath's), so
 * structural parity vs the frozen goldens is itself a result. What it does NOT bring is PrismPath's
 * value: no portability refusal, no certified locked P1 routing, no dual-implementation
 * certification — the capability gaps the comparison exists to show.
 */

import { createMachine, getNextSnapshot, type AnyMachineSnapshot } from "xstate";
import type { FlowKernel, KernelGraph } from "./kernelClient";

const FRONTMATTER = /^---\s*\n([\s\S]*?)\n---\s*\n/;
const NODE = /^##\s+(\S+)\s*$/gm;
const EDGE = /^->\s*(\S+)\s*:\s*on\s+event\s+(\S+)\s*$/gm;

interface ParsedNode {
  instruction: string;
  edges: { target: string; event: string }[];
}
interface Parsed {
  name: string;
  start: string;
  nodes: Record<string, ParsedNode>;
}

/** Parse a Journeyman lesson doc — independent of PrismPath's parser (so parity is meaningful). */
export function parseLesson(text: string): Parsed {
  const fm = FRONTMATTER.exec(text);
  const meta: Record<string, string> = {};
  if (fm) {
    for (const line of fm[1].split("\n")) {
      const i = line.indexOf(":");
      if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
  }
  const body = fm ? text.slice(fm.index + fm[0].length) : text;

  const marks: { name: string; start: number; end: number }[] = [];
  NODE.lastIndex = 0;
  for (let m = NODE.exec(body); m; m = NODE.exec(body)) {
    marks.push({ name: m[1], start: m.index, end: NODE.lastIndex });
  }
  const nodes: Record<string, ParsedNode> = {};
  for (let i = 0; i < marks.length; i++) {
    const start = marks[i].end;
    // A section runs to the next step heading, not the next "##": prose may quote a markdown heading inline
    // (ch14-03 names a decision record's `## Context` section).
    const end = i + 1 < marks.length ? marks[i + 1].start : body.length;
    const section = body.slice(start, end);
    const edges: { target: string; event: string }[] = [];
    EDGE.lastIndex = 0;
    for (let e = EDGE.exec(section); e; e = EDGE.exec(section)) {
      edges.push({ target: e[1], event: e[2] });
    }
    nodes[marks[i].name] = {
      instruction: section.replace(EDGE, "").trim(),
      edges,
    };
  }
  return { name: meta.name ?? "", start: meta.start ?? "", nodes };
}

/** Build an XState machine from a parsed lesson: each node a state, each edge an `on` transition. */
function toMachine(parsed: Parsed) {
  const states: Record<string, { on?: Record<string, string> }> = {};
  for (const [name, node] of Object.entries(parsed.nodes)) {
    const on: Record<string, string> = {};
    for (const e of node.edges) {
      if (!(e.event in on)) on[e.event] = e.target; // first edge wins, matching eventTarget
    }
    states[name] = node.edges.length ? { on } : {};
  }
  return createMachine({
    id: parsed.name || "lesson",
    initial: parsed.start || Object.keys(parsed.nodes)[0],
    states,
  });
}

function serialize(parsed: Parsed): KernelGraph {
  const nodes: KernelGraph["nodes"] = {};
  for (const [name, node] of Object.entries(parsed.nodes)) {
    nodes[name] = {
      instruction: node.instruction,
      // Every Journeyman edge is an event edge; XState has no error/deterministic-predicate concept.
      edges: node.edges.map((e) => ({
        target: e.target,
        condition: `on event ${e.event}`,
        isEvent: true,
        eventName: e.event,
        isError: false,
        isDeterministic: false,
      })),
    };
  }
  return { name: parsed.name, start: parsed.start, nodes };
}

export function buildXstateKernel(): FlowKernel {
  return {
    backend: "xstate",
    loadGraph: async (flowText: string) => serialize(parseLesson(flowText)),
    advance: async (current: string, event: string, flowText: string) => {
      const machine = toMachine(parseLesson(flowText));
      let snapshot: AnyMachineSnapshot;
      try {
        snapshot = machine.resolveState({ value: current });
      } catch {
        return null; // `current` is not a state in this machine
      }
      // `.can` is the authority on whether an edge handles this event — TRUE even for a
      // self-transition (a node that re-runs in place, e.g. a `*_rerun` loop), which a bare
      // state-value comparison would miss. No handling edge => no advance.
      if (!snapshot.can({ type: event })) return null;
      const next = getNextSnapshot(machine, snapshot, { type: event });
      return String(next.value);
    },
  };
}
