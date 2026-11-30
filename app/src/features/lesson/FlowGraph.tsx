import type { FlowGraph as Spec, FlowTier, FlowNode, FlowEdge } from "../../content/visualization";

/**
 * A PrismPath FLOW as a diagram: nodes as boxes, edges coloured by routing TIER (deterministic /
 * semantic / error / event) — the routing model made visible. Laid out top-down by distance from the
 * start node; it renders pure pack DATA and is the built-in renderer for the `flow_graph` kind, the
 * second proof that the visualizer seam generalises (Rust ownership timelines → flow graphs).
 */

const TIER_COLOR: Record<FlowTier, string> = {
  deterministic: "var(--tier-deterministic)",
  semantic: "var(--tier-semantic)",
  error: "var(--tier-error)",
  event: "var(--tier-event)",
};
const TIER_LABEL: Record<FlowTier, string> = {
  deterministic: "deterministic (a when rule)",
  semantic: "semantic (a judgment)",
  error: "on error",
  event: "on event / timeout",
};

const NODE_W = 148;
const NODE_H = 40;
const COL_GAP = 180;
const ROW_GAP = 92;
const PAD = 20;

interface Pos {
  x: number;
  y: number;
}

/** Assign each node a layer = shortest distance from the start node (BFS; cycle-safe). */
function layout(spec: Spec): {
  pos: Map<string, Pos>;
  width: number;
  height: number;
} {
  const start = spec.nodes.find((n: FlowNode) => n.role === "start")?.id ?? spec.nodes[0].id;
  const layer = new Map<string, number>([[start, 0]]);
  const queue = [start];
  const adj = new Map<string, string[]>();
  for (const e of spec.edges) {
    (adj.get(e.from) ?? adj.set(e.from, []).get(e.from)!).push(e.to);
  }
  while (queue.length) {
    const id = queue.shift()!;
    const d = layer.get(id)!;
    for (const to of adj.get(id) ?? []) {
      if (!layer.has(to)) {
        layer.set(to, d + 1);
        queue.push(to);
      }
    }
  }
  const maxLayer = Math.max(0, ...[...layer.values()]);
  // Unreached nodes (only inbound / isolated) go on a final layer.
  for (const n of spec.nodes) if (!layer.has(n.id)) layer.set(n.id, maxLayer + 1);

  // Group by layer, preserving declaration order within a layer.
  const byLayer = new Map<number, string[]>();
  for (const n of spec.nodes) {
    const l = layer.get(n.id)!;
    (byLayer.get(l) ?? byLayer.set(l, []).get(l)!).push(n.id);
  }
  const widest = Math.max(...[...byLayer.values()].map((a) => a.length));
  const canvasW = (widest - 1) * COL_GAP + NODE_W + 2 * PAD;
  const layers = Math.max(...[...byLayer.keys()]) + 1;
  const canvasH = (layers - 1) * ROW_GAP + NODE_H + 2 * PAD;

  const pos = new Map<string, Pos>();
  for (const [l, ids] of byLayer) {
    const rowW = (ids.length - 1) * COL_GAP;
    const startX = (canvasW - 2 * PAD - rowW) / 2 + PAD;
    ids.forEach((id, i) => {
      pos.set(id, { x: startX + i * COL_GAP, y: l * ROW_GAP + PAD });
    });
  }
  return { pos, width: canvasW, height: canvasH };
}

function FlowGraphEdges({ edges, pos }: { edges: FlowEdge[]; pos: Map<string, Pos> }) {
  return (
    <>
      {edges.map((e, i) => {
        const s = pos.get(e.from)!;
        const t = pos.get(e.to)!;
        const tier = e.tier ?? "deterministic";
        const color = TIER_COLOR[tier];
        const forward = t.y > s.y;
        const sx = s.x + NODE_W / 2;
        const tx = t.x + NODE_W / 2;
        const sy = forward ? s.y + NODE_H : s.y + NODE_H / 2;
        const ty = forward ? t.y : t.y + NODE_H / 2;
        // Back / lateral edges bow out to the side so they don't overlap the boxes.
        const d = forward ? `M${sx},${sy} L${tx},${ty}` : `M${sx},${sy} C${sx + 90},${sy} ${tx + 90},${ty} ${tx},${ty}`;
        const mx = (sx + tx) / 2 + (forward ? 0 : 60);
        const my = (sy + ty) / 2;
        return (
          <g key={i}>
            <path
              d={d}
              fill="none"
              style={{ stroke: color }}
              strokeWidth={2}
              strokeDasharray={tier === "semantic" ? "5 4" : undefined}
              markerEnd={`url(#arw-${tier})`}
            />
            {e.condition && (
              <text x={mx} y={my - 3} className="viz-flow-cond" textAnchor="middle">
                {e.condition}
              </text>
            )}
          </g>
        );
      })}
    </>
  );
}

function FlowGraphNodes({ spec, pos }: { spec: Spec; pos: Map<string, Pos> }) {
  return (
    <>
      {spec.nodes.map((n) => {
        const p = pos.get(n.id)!;
        const role = nodeRole(n, spec);
        return (
          <g key={n.id} transform={`translate(${p.x},${p.y})`}>
            <rect
              width={NODE_W}
              height={NODE_H}
              rx={role === "terminal" ? 18 : 8}
              className={`viz-flow-node viz-flow-node-${role}`}
            />
            <text
              x={NODE_W / 2}
              y={NODE_H / 2}
              className="viz-flow-nodelabel"
              textAnchor="middle"
              dominantBaseline="central"
            >
              {n.label}
            </text>
          </g>
        );
      })}
    </>
  );
}

export function FlowGraph({ spec }: { spec: Spec }) {
  const { pos, width, height } = layout(spec);
  const usedTiers = new Set<FlowTier>(spec.edges.map((e: FlowEdge) => e.tier ?? "deterministic"));

  return (
    <figure className="viz-flow">
      <figcaption className="viz-title">
        <span className="viz-badge" aria-hidden="true">
          ⇄
        </span>{" "}
        {spec.title}
      </figcaption>

      <div className="viz-flow-scroll">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="viz-flow-svg"
          role="img"
          aria-label={flowAria(spec)}
          style={{ maxWidth: width }}
        >
          <defs>
            {[...usedTiers].map((t) => (
              <marker
                key={t}
                id={`arw-${t}`}
                viewBox="0 0 8 8"
                refX="7"
                refY="4"
                markerWidth="7"
                markerHeight="7"
                orient="auto-start-reverse"
              >
                <path d="M0,0 L8,4 L0,8 z" style={{ fill: TIER_COLOR[t] }} />
              </marker>
            ))}
          </defs>
          {/* Edges first, so nodes sit on top. */}
          <FlowGraphEdges edges={spec.edges} pos={pos} />
          {/* Nodes. */}
          <FlowGraphNodes spec={spec} pos={pos} />
        </svg>
      </div>

      <ul className="viz-legend viz-flow-legend">
        {[...usedTiers].map((t) => (
          <li key={t}>
            <span className="viz-swatch" style={{ background: TIER_COLOR[t] }} aria-hidden="true" />
            {TIER_LABEL[t]}
          </li>
        ))}
      </ul>

      {spec.caption && <p className="viz-caption">{spec.caption}</p>}
    </figure>
  );
}

/** A node's effective role: declared, or inferred (no outgoing edges ⇒ terminal). */
function nodeRole(n: FlowNode, spec: Spec): "start" | "step" | "terminal" {
  if (n.role) return n.role;
  const hasOut = spec.edges.some((e: FlowEdge) => e.from === n.id);
  return hasOut ? "step" : "terminal";
}

function flowAria(spec: Spec): string {
  const nodes = spec.nodes.map((n: FlowNode) => n.label).join(", ");
  const edges = spec.edges
    .map((e: FlowEdge) => {
      const from = spec.nodes.find((n: FlowNode) => n.id === e.from)?.label ?? e.from;
      const to = spec.nodes.find((n: FlowNode) => n.id === e.to)?.label ?? e.to;
      const via = e.condition ? ` (${e.condition}, ${e.tier ?? "deterministic"})` : "";
      return `${from} → ${to}${via}`;
    })
    .join("; ");
  return `Flow ${spec.title}. Nodes: ${nodes}. Edges: ${edges}.`;
}
