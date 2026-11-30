/**
 * Pack-declared VISUALIZATIONS — the data half of the visualizer seam.
 *
 * A visualization is DATA, never code: a pack ships a declared spec and the shell renders it with a
 * built-in component (see components/Visualizer.tsx). This keeps the architecture's rule intact —
 * nothing in a pack executes — while letting a pack teach a concept the shell knows nothing about.
 * The shell owns the RENDERER (generic per kind); the pack owns the CONTENT (the specific example).
 *
 * The first kind is the borrow checker's core mental model — an OWNERSHIP TIMELINE: for a small Rust
 * snippet, each binding's live range (NLL), the point a value is moved, borrow spans by kind, and the
 * line where the borrow checker complains. It is generic in shape (a Python pack could show variable
 * lifetimes; a networking pack, a connection's phases) but the DATA is the pack's.
 *
 * The shell VERIFIES what it loads: `parseVisualizations` drops any spec it cannot fully validate
 * rather than trusting a pack to be well-formed, and returns `[]` on anything unexpected.
 */

export type BindingRole = "owner" | "shared_borrow" | "mut_borrow";

export interface OwnershipBinding {
  /** The variable, as written in the code (e.g. "s", "r1"). */
  name: string;
  role: BindingRole;
  /** 1-indexed code line where the binding comes to life (its declaration). */
  from: number;
  /** 1-indexed line of its LAST use — the end of the live range under non-lexical lifetimes. */
  lastUse: number;
  /** 1-indexed line where its lexical scope ends (the closing brace). `>= lastUse`. */
  scopeEnd: number;
  /** For an owner: the line where the value is MOVED out, ending ownership early. */
  moved?: number;
  /** For a borrow: the owner name it borrows from. */
  borrows?: string;
}

export interface OwnershipTimeline {
  kind: "ownership_timeline";
  title: string;
  /** The Rust snippet, one string per line (1-indexed by position, aligned to the diagram rows). */
  code: string[];
  bindings: OwnershipBinding[];
  /** Where the borrow checker complains, if this example is the failing case. */
  error?: { line: number; message: string };
  caption?: string;
}

/** How an edge is decided — PrismPath's routing tiers, which colour the flow-graph edges. */
export type FlowTier = "deterministic" | "semantic" | "error" | "event";

export interface FlowNode {
  id: string;
  label: string;
  /** start = the entry node; terminal = a node with no outgoing edges; step otherwise. */
  role?: "start" | "step" | "terminal";
}

export interface FlowEdge {
  from: string;
  to: string;
  /** The routing condition shown on the edge (e.g. "when amount <= 500"). */
  condition?: string;
  tier?: FlowTier;
}

/**
 * A PrismPath FLOW made visible — nodes as boxes, edges coloured by routing tier. Generic in shape
 * (any state machine), PrismPath in use. Laid out top-down by distance from the start node.
 */
export interface FlowGraph {
  kind: "flow_graph";
  title: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  caption?: string;
}

/** The union of every visualization kind the shell can render. Extend as kinds are added. */
export type VisualizationSpec = OwnershipTimeline | FlowGraph;

export const FLOW_TIERS: ReadonlySet<string> = new Set<FlowTier>(["deterministic", "semantic", "error", "event"]);

const ROLES: ReadonlySet<string> = new Set<BindingRole>(["owner", "shared_borrow", "mut_borrow"]);

function isInt(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= 1;
}

function validBinding(b: unknown, lines: number): b is OwnershipBinding {
  if (!b || typeof b !== "object") return false;
  const o = b as Record<string, unknown>;
  if (typeof o.name !== "string" || !o.name) return false;
  if (typeof o.role !== "string" || !ROLES.has(o.role)) return false;
  // Every line reference must be a real line, and the ranges must be ordered.
  if (!isInt(o.from) || !isInt(o.lastUse) || !isInt(o.scopeEnd)) return false;
  if (o.from > lines || o.lastUse > lines || o.scopeEnd > lines) return false;
  if (o.lastUse < o.from || o.scopeEnd < o.lastUse) return false;
  if (o.moved !== undefined && (!isInt(o.moved) || o.moved > lines)) return false;
  if (o.borrows !== undefined && typeof o.borrows !== "string") return false;
  return true;
}

function str(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

function parseOwnershipTimeline(o: Record<string, unknown>): VisualizationSpec | null {
  if (!str(o.title)) return null;
  if (!Array.isArray(o.code) || o.code.length === 0) return null;
  if (!o.code.every((l) => typeof l === "string")) return null;
  const lines = o.code.length;
  if (!Array.isArray(o.bindings) || o.bindings.length === 0) return null;
  if (!o.bindings.every((b) => validBinding(b, lines))) return null;
  if (o.error !== undefined) {
    const e = o.error as Record<string, unknown>;
    if (!e || typeof e !== "object" || !isInt(e.line) || e.line > lines) return null;
    if (!str(e.message)) return null;
  }
  if (o.caption !== undefined && typeof o.caption !== "string") return null;
  return o as unknown as VisualizationSpec;
}

function parseFlowGraph(o: Record<string, unknown>): VisualizationSpec | null {
  if (!str(o.title)) return null;
  if (!Array.isArray(o.nodes) || o.nodes.length === 0) return null;
  const ids = new Set<string>();
  for (const n of o.nodes) {
    if (!n || typeof n !== "object") return null;
    const nn = n as Record<string, unknown>;
    if (!str(nn.id) || !str(nn.label)) return null;
    if (ids.has(nn.id)) return null; // ids must be unique
    if (nn.role !== undefined && nn.role !== "start" && nn.role !== "step" && nn.role !== "terminal") return null;
    ids.add(nn.id);
  }
  if (!Array.isArray(o.edges)) return null;
  for (const e of o.edges) {
    if (!e || typeof e !== "object") return null;
    const ee = e as Record<string, unknown>;
    // Every edge must connect real nodes — a dangling edge would render into nothing.
    if (!str(ee.from) || !str(ee.to) || !ids.has(ee.from) || !ids.has(ee.to)) return null;
    if (ee.condition !== undefined && typeof ee.condition !== "string") return null;
    if (ee.tier !== undefined && !FLOW_TIERS.has(ee.tier as string)) return null;
  }
  if (o.caption !== undefined && typeof o.caption !== "string") return null;
  return o as unknown as VisualizationSpec;
}

/** Validate one spec, returning it typed or `null` if it is not fully well-formed. */
export function parseVisualization(raw: unknown): VisualizationSpec | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (o.kind === "ownership_timeline") return parseOwnershipTimeline(o);
  if (o.kind === "flow_graph") return parseFlowGraph(o);
  return null;
}

/** Validate a pack's list of visualizations, dropping any malformed entry. Never throws. */
export function parseVisualizations(raw: unknown): VisualizationSpec[] {
  if (!Array.isArray(raw)) return [];
  const out: VisualizationSpec[] = [];
  for (const item of raw) {
    const spec = parseVisualization(item);
    if (spec) out.push(spec);
  }
  return out;
}

/** A short text alternative for one binding's lifetime — the a11y description the diagram needs. */
export function describeBinding(b: OwnershipBinding): string {
  const kind =
    b.role === "owner"
      ? "owns a value"
      : b.role === "mut_borrow"
        ? `mutably borrows ${b.borrows ?? "a value"}`
        : `shares a borrow of ${b.borrows ?? "a value"}`;
  const life = b.from === b.lastUse ? `line ${b.from}` : `lines ${b.from}–${b.lastUse}`;
  const moved = b.moved ? `, moved out at line ${b.moved}` : "";
  const dead = b.scopeEnd > b.lastUse ? `, in scope but unused until line ${b.scopeEnd}` : "";
  return `${b.name} ${kind}, live ${life}${moved}${dead}.`;
}
