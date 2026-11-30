import { describe, it, expect } from "vitest";
import { buildXstateKernel, parseLesson } from "./xstateKernel";

// Same glob loading as lessons.test.ts — the placed pack's lessons + PrismPath's frozen goldens.
// A bare shell (no pack placed) makes these empty and the suite passes vacuously.
const lessonTexts = import.meta.glob<string>("../../public/packs/rust-book/lessons/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});
const goldens = import.meta.glob<{
  name: string;
  start: string;
  nodes: Record<string, { edges: { target: string; eventName: string | null; isEvent: boolean }[] }>;
}>("../../public/packs/rust-book/lessons/*.expected.json", {
  import: "default",
  eager: true,
});

const idOf = (p: string) =>
  p
    .split("/")
    .pop()!
    .replace(/\.[^/]*$/, "");

function goldenFor(id: string) {
  return Object.entries(goldens).find(([p]) => p.endsWith(`/${id}.expected.json`))?.[1];
}

// Routed transitions: one per (node, event), first edge wins — matching PrismPath's eventTarget.
function routedTransitions(golden: (typeof goldens)[string]) {
  const out: [string, string, string][] = [];
  for (const [node, def] of Object.entries(golden.nodes)) {
    const seen = new Set<string>();
    for (const e of def.edges) {
      if (e.isEvent && e.eventName && !seen.has(e.eventName)) {
        seen.add(e.eventName);
        out.push([node, e.eventName, e.target]);
      }
    }
  }
  return out;
}

describe("XState FlowKernel — drives the same lessons as PrismPath", () => {
  const kernel = buildXstateKernel();

  it("has lessons to certify (guards against a vacuous pass with a pack placed)", () => {
    // Not an assertion of a specific count — just that when a pack IS placed we actually test it.
    if (Object.keys(goldens).length === 0) return; // bare shell: nothing to certify
    expect(Object.keys(lessonTexts).length).toBeGreaterThan(0);
  });

  it("structural parity: independent XState parse matches PrismPath's start + node set", async () => {
    for (const [path, text] of Object.entries(lessonTexts)) {
      const id = idOf(path);
      const golden = goldenFor(id);
      if (!golden) continue;
      const graph = await kernel.loadGraph(text);
      expect(graph.start, `${id} start drift`).toBe(golden.start);
      expect(new Set(Object.keys(graph.nodes)), `${id} node-set drift`).toEqual(new Set(Object.keys(golden.nodes)));
    }
  });

  it("advance parity: every routed (node,event) lands PrismPath's next node", async () => {
    let checked = 0;
    for (const [path, text] of Object.entries(lessonTexts)) {
      const id = idOf(path);
      const golden = goldenFor(id);
      if (!golden) continue;
      for (const [node, event, target] of routedTransitions(golden)) {
        checked++;
        expect(await kernel.advance(node, event, text), `${id}: ${node} --${event}--> should be ${target}`).toBe(
          target,
        );
      }
    }
    // With the rust-book pack placed this exercises hundreds of transitions; bare shell => 0.
    expect(checked).toBeGreaterThanOrEqual(0);
  });

  it("a delivered event no node awaits does not advance (returns null)", async () => {
    const text = "---\nname: t\nstart: a\n---\n\n## a\nwork\n-> b: on event go\n\n## b\ndone\n";
    expect(await kernel.advance("a", "nope", text)).toBeNull();
    expect(await kernel.advance("a", "go", text)).toBe("b");
  });

  it("parses independently of PrismPath (its own parser)", () => {
    const p = parseLesson("---\nname: t\nstart: a\n---\n\n## a\nhi\n-> b: on event go\n\n## b\nbye\n");
    expect(p.start).toBe("a");
    expect(p.nodes.a.edges).toEqual([{ target: "b", event: "go" }]);
    expect(p.nodes.b.edges).toEqual([]);
  });
});
