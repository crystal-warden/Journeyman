import { describe, it, expect } from "vitest";
import { parseVisualization, parseVisualizations, describeBinding } from "./visualization";

const VALID = {
  kind: "ownership_timeline",
  title: "A move",
  code: ["fn main() {", '  let s1 = String::from("h");', "  let s2 = s1;", "}"],
  bindings: [
    { name: "s1", role: "owner", from: 2, lastUse: 3, scopeEnd: 3, moved: 3 },
    { name: "s2", role: "owner", from: 3, lastUse: 3, scopeEnd: 4 },
  ],
  error: { line: 3, message: "moved" },
};

describe("parseVisualization — the shell verifies pack data, never trusts it", () => {
  it("accepts a well-formed ownership timeline", () => {
    const spec = parseVisualization(VALID);
    expect(spec).not.toBeNull();
    expect(spec!.kind).toBe("ownership_timeline");
    if (spec && spec.kind === "ownership_timeline") {
      expect(spec.bindings).toHaveLength(2);
    }
  });

  it("rejects an unknown kind (only renderers the shell has may load)", () => {
    expect(parseVisualization({ ...VALID, kind: "quantum_foam" })).toBeNull();
  });

  it("rejects a binding whose line refs point past the code", () => {
    const bad = {
      ...VALID,
      bindings: [{ name: "x", role: "owner", from: 2, lastUse: 99, scopeEnd: 99 }],
    };
    expect(parseVisualization(bad)).toBeNull();
  });

  it("rejects out-of-order ranges (lastUse before from, scopeEnd before lastUse)", () => {
    const back = {
      ...VALID,
      bindings: [{ name: "x", role: "owner", from: 3, lastUse: 2, scopeEnd: 4 }],
    };
    expect(parseVisualization(back)).toBeNull();
  });

  it("rejects an unknown role and missing required fields", () => {
    expect(
      parseVisualization({
        ...VALID,
        bindings: [{ name: "x", role: "pointer", from: 2, lastUse: 3, scopeEnd: 3 }],
      }),
    ).toBeNull();
    expect(parseVisualization({ kind: "ownership_timeline", title: "t" })).toBeNull();
    expect(parseVisualization({ ...VALID, code: [] })).toBeNull();
  });

  it("rejects an error annotation pointing past the code", () => {
    expect(parseVisualization({ ...VALID, error: { line: 50, message: "x" } })).toBeNull();
  });
});

describe("parseVisualizations — drops the bad, keeps the good, never throws", () => {
  it("filters a mixed list to only the well-formed specs", () => {
    const list = [VALID, { kind: "nope" }, 42, null, { ...VALID, title: "Second" }];
    const out = parseVisualizations(list);
    expect(out).toHaveLength(2);
    expect(out.map((s) => s.title)).toEqual(["A move", "Second"]);
  });

  it("is empty for non-arrays and junk", () => {
    expect(parseVisualizations(undefined)).toEqual([]);
    expect(parseVisualizations({})).toEqual([]);
    expect(parseVisualizations("x")).toEqual([]);
  });
});

const FLOW = {
  kind: "flow_graph",
  title: "triage",
  nodes: [
    { id: "a", label: "read", role: "start" },
    { id: "b", label: "refund", role: "terminal" },
    { id: "c", label: "escalate", role: "terminal" },
  ],
  edges: [
    { from: "a", to: "b", condition: "when x", tier: "deterministic" },
    { from: "a", to: "c", condition: "judgment", tier: "semantic" },
  ],
};

describe("parseVisualization — flow_graph (the second visualizer kind)", () => {
  it("accepts a well-formed flow graph", () => {
    const spec = parseVisualization(FLOW);
    expect(spec?.kind).toBe("flow_graph");
    expect(spec && "nodes" in spec && spec.nodes).toHaveLength(3);
  });

  it("rejects an edge that references a node that does not exist", () => {
    expect(parseVisualization({ ...FLOW, edges: [{ from: "a", to: "ZZZ" }] })).toBeNull();
  });

  it("rejects an unknown tier and duplicate node ids", () => {
    expect(parseVisualization({ ...FLOW, edges: [{ from: "a", to: "b", tier: "psychic" }] })).toBeNull();
    expect(
      parseVisualization({
        ...FLOW,
        nodes: [
          { id: "a", label: "one" },
          { id: "a", label: "dup" },
        ],
      }),
    ).toBeNull();
  });

  it("requires at least one node and well-typed fields", () => {
    expect(parseVisualization({ kind: "flow_graph", title: "t", nodes: [], edges: [] })).toBeNull();
    expect(parseVisualization({ kind: "flow_graph", title: "t", nodes: [{ id: "a" }], edges: [] })).toBeNull();
  });

  it("the two kinds coexist in one pack list", () => {
    const out = parseVisualizations([VALID, FLOW, { kind: "nope" }]);
    expect(out.map((s) => s.kind)).toEqual(["ownership_timeline", "flow_graph"]);
  });
});

describe("describeBinding — the a11y text alternative", () => {
  it("states ownership, live range, and a move", () => {
    const t = describeBinding({ name: "s1", role: "owner", from: 2, lastUse: 3, scopeEnd: 3, moved: 3 });
    expect(t).toContain("s1 owns a value");
    expect(t).toContain("lines 2–3");
    expect(t).toContain("moved out at line 3");
  });

  it("names the borrowed owner for a borrow", () => {
    const t = describeBinding({ name: "r2", role: "mut_borrow", borrows: "s", from: 4, lastUse: 5, scopeEnd: 6 });
    expect(t).toContain("r2 mutably borrows s");
  });
});
