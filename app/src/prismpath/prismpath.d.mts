/**
 * Type declarations for the vendored PrismPath portable kernel (`prismpath.mjs`).
 *
 * The kernel is plain dependency-free ESM copied verbatim from the PrismPath repo
 * (`prismpath/portable/prismpath.mjs`) so it stays diffable against upstream — types live here
 * rather than in the source. Only the surface Journeyman uses is declared.
 */

/** A transition: `[targetNode, condition]`. */
export type Edge = [string, string];

export interface FlowNode {
  name: string;
  instruction: string;
  edges: Edge[];
}

export interface FlowGraph {
  name: string;
  start: string;
  nodes: Record<string, FlowNode>;
}

/** What a flow is waiting on when it suspends. */
export interface Pending {
  node: string;
  wait?: boolean;
  awaiting?: string[];
  reason?: string;
  timeout_s?: number | null;
  candidates?: { target: string; condition: string }[];
  spawn?: unknown;
  /** P1: the target locked routing would choose, reported while suspended below humanFloor. */
  would_pick?: string | null;
}

export interface RunResult {
  path: string[];
  steps: unknown[];
  /** "terminal" | "waiting" | "stuck" | "max_steps" | "error" */
  stopped: string;
  state: unknown;
  pending: Pending | null;
}

/** What a worker/agent returns for a node: free text, or structured fields plus `text`. */
export type AgentOutcome =
  | string
  | {
      text?: string;
      wait?: boolean;
      spawn?: unknown;
      timeout_s?: number | null;
      reason?: string;
      [field: string]: unknown;
    };

export type Agent = (node: string, instruction: string, state: unknown) => AgentOutcome;

/**
 * A P1 lockfile: pinned condition/centroid vectors (base64 little-endian f32), as data. The
 * kernel never embeds anything itself — the caller supplies `embed` and the lock supplies the
 * pinned side, which is what makes locked semantic routing reproducible.
 */
export interface Lock {
  embedder: { dim: number; [k: string]: unknown };
  conditions?: Record<string, string>;
  centroids?: Record<string, { vec: string; [k: string]: unknown }>;
  [k: string]: unknown;
}

export interface RunOptions {
  maxSteps?: number;
  start?: string | null;
  state?: unknown;
  onStep?: ((result: RunResult, pendingNode: string) => void) | null;
  /** With `embed`, semantic edges route against these pinned vectors instead of refusing. */
  lock?: Lock | null;
  embed?: ((text: string) => Float32Array) | null;
  humanFloor?: number | null;
}

/** Parse a flow document (YAML frontmatter + `## node` headings + `-> target: condition`). */
export function parse(text: string): FlowGraph;

/**
 * Execute a portable flow. Refuses a flow with a semantic edge on a reachable node — unless
 * `lock` + `embed` are supplied and the lock covers every semantic condition (P1).
 */
export function run(graph: FlowGraph, agent: Agent, opts?: RunOptions): RunResult;

/** Base64 (little-endian f32) → Float32Array; the lockfile's vector encoding. */
export function decodeVec(b64: string): Float32Array;

/** A locked routing decision: the chosen target and the routing info the ledger records. */
export interface LockedRouteResult {
  target: string;
  info: {
    used: string;
    locked: boolean;
    score: number;
    margin: number;
    sims: Record<string, number>;
  };
}

/**
 * Single-step locked routing for suggestion-layer consumers: route one text at one node's semantic
 * edges (`[target, condition]` pairs) against a lockfile's pinned vectors. `embed` is synchronous.
 */
export function lockedRoute(
  text: string,
  semEdges: [string, string][],
  lock: unknown,
  embed: (t: string) => Float32Array | number[],
): LockedRouteResult;

/** Semantic (ML-requiring) edges reachable in this graph — empty means floor-tier safe. */
export function portabilityViolations(graph: FlowGraph): { node: string; target: string; condition: string }[];

/** The node an `on event <name>` edge leads to from `node`, or null. */
export function eventTarget(graph: FlowGraph, node: string, event: string): string | null;

export function isEvent(condition: string): boolean;
export function eventName(condition: string): string;
export function isDeterministic(condition: string): boolean;
export function isSemantic(condition: string): boolean;
export function isError(condition: string): boolean;
export function errorExpr(condition: string): string;
export function evalCondition(condition: string, ctx: Record<string, unknown>): boolean;
export class PredicateError extends Error {}
