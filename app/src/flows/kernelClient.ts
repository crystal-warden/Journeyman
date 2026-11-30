/**
 * The flow kernel, behind one interface — and behind a BUILD GATE.
 *
 * Journeyman is a harness; the routing kernel is a PLUG. The default plug is PrismPath (two
 * certified implementations: native prismpath-rs in the Tauri shell, the vendored `.mjs` in the
 * webview — both pass the same frozen conformance corpora, which is why runtime selection is
 * safe). But the shell must be able to exist WITHOUT it: building with
 * `VITE_JOURNEYMAN_NO_KERNEL=1` excludes the vendored kernel from the bundle entirely, and
 * `getFlowKernel()` resolves to null — the UI renders curriculum without choreography and says
 * so. A different orchestrator (langgraph, anything) plugs in by implementing this interface;
 * the contract is deliberately small: parse a lesson into classified steps, deliver an event.
 *
 * Kernels are selected by AVAILABILITY, never specialized by feature. Telemetry, audit and the
 * like are HOST capabilities watching from outside; a capability grown inside one kernel and
 * not the other would quietly fork the spec the corpus froze.
 *
 * EDGES ARRIVE PRE-CLASSIFIED. The UI never interprets a condition string: `isEvent`,
 * `eventName`, `isError`, `isDeterministic` come from the kernel that parsed the flow. Both
 * backends produce this one shape, and per-lesson goldens are asserted from both sides so the
 * shapes cannot drift apart unnoticed.
 */

export interface KernelEdge {
  target: string;
  condition: string;
  isEvent: boolean;
  eventName: string | null;
  isError: boolean;
  isDeterministic: boolean;
}

export interface KernelGraph {
  name: string;
  start: string;
  nodes: Record<string, { instruction: string; edges: KernelEdge[] }>;
}

export interface FlowKernel {
  /** Which implementation answered — recorded, so behavior is attributable to a kernel. */
  readonly backend: "native" | "mjs" | "xstate";
  /** Parse a flow document. */
  loadGraph(flowText: string): Promise<KernelGraph>;
  /** Deliver an event at a step; null when it does not apply there. */
  advance(current: string, event: string, flowText: string): Promise<string | null>;
}

// ------------------------------------------------------------------ the .mjs backend

/**
 * Loaded DYNAMICALLY so a no-kernel build can drop the vendored kernel from the bundle: with
 * the flag defined at build time the branch below is statically dead and the import — and the
 * kernel chunk — is eliminated.
 */
async function mjsKernel(): Promise<FlowKernel | null> {
  if (import.meta.env.VITE_JOURNEYMAN_NO_KERNEL) {
    return null;
  }
  const pp = await import("./../prismpath/prismpath.mjs");

  const serialize = (graph: import("../prismpath/prismpath.mjs").FlowGraph): KernelGraph => {
    const nodes: KernelGraph["nodes"] = {};
    for (const [name, node] of Object.entries(graph.nodes)) {
      nodes[name] = {
        instruction: node.instruction,
        edges: node.edges.map(([target, condition]) => ({
          target,
          condition,
          isEvent: pp.isEvent(condition),
          eventName: pp.isEvent(condition) ? pp.eventName(condition) : null,
          isError: pp.isError(condition),
          isDeterministic: pp.isDeterministic(condition),
        })),
      };
    }
    return { name: graph.name, start: graph.start, nodes };
  };

  return {
    backend: "mjs",
    loadGraph: async (flowText: string) =>
      serialize(pp.parse(flowText) as import("../prismpath/prismpath.mjs").FlowGraph),
    advance: async (current, event, flowText: string) =>
      pp.eventTarget(pp.parse(flowText) as import("../prismpath/prismpath.mjs").FlowGraph, current, event),
  };
}

// ----------------------------------------------------------------- the native backend

function nativeKernel(invoke: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>): FlowKernel {
  return {
    backend: "native",
    loadGraph: (flowText: string) => invoke<KernelGraph>("flow_graph", { flowText }),
    advance: (current, event, flowText: string) => invoke<string | null>("flow_advance", { flowText, current, event }),
  };
}

// ------------------------------------------------------------ locked routing (suggestions)

/**
 * The vendored kernel's single-step locked router, for the suggestion layer.
 *
 * Locked routing is a pure function of the lock's vectors — identical across backends and certified
 * against the frozen locked corpora — so the suggestion layer uses the `.mjs` reference regardless
 * of which kernel drives flows, rather than forking the routing math. Gated by the same no-kernel
 * flag as `mjsKernel`: a kernel-free build drops the import and returns null (semantic tier
 * dormant, floor path only — exactly the browser/preview behavior).
 *
 * `embed` is synchronous by the kernel's contract; callers embed the text first (async, native)
 * and pass `() => vec`. The `lock` is the raw lockfile JSON — the kernel decodes its base64 vectors.
 */
export async function lockedRouteVia(
  text: string,
  semEdges: [string, string][],
  lock: unknown,
  embed: (t: string) => Float32Array | number[],
): Promise<import("./suggestion").RouteDecision | null> {
  if (import.meta.env.VITE_JOURNEYMAN_NO_KERNEL) return null;
  const pp = await import("./../prismpath/prismpath.mjs");
  return pp.lockedRoute(text, semEdges, lock, embed) as import("./suggestion").RouteDecision;
}

// ---------------------------------------------------------------------- selection

let selected: Promise<FlowKernel | null> | null = null;

/**
 * Resolve the kernel for this session, once — or null when no kernel is installed.
 *
 * The probe is a real `flow_graph` call, not a feature flag: "the shell exists" is not the same
 * claim as "the shell's kernel answers". A shell whose kernel errors falls back to the `.mjs`
 * kernel — same spec, so nothing behavioral changes, and the backend tag records what ran.
 */
export function getFlowKernel(): Promise<FlowKernel | null> {
  if (!selected) {
    selected = (async () => {
      // An explicit alternate kernel, for the pluggability demo / comparison. Dynamically imported
      // and gated so it never enters the default or no-kernel bundle. `xstate` is the closest-
      // paradigm alternative: a lesson is a statechart, so it drives them in its native model.
      if (import.meta.env.VITE_JOURNEYMAN_KERNEL === "xstate") {
        const { buildXstateKernel } = await import("./xstateKernel");
        return buildXstateKernel();
      }
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const native = nativeKernel(invoke);
        // The probe: parse a minimal flow natively. A feature-gated build without the kernel
        // answers with an error and we fall through.
        await native.loadGraph("---\nname: probe\nstart: a\n---\n\n## a\nprobe\n");
        return native;
      } catch {
        return mjsKernel();
      }
    })();
  }
  return selected;
}

/** Test seam: reset the memoized selection. */
export function resetFlowKernelForTests(): void {
  selected = null;
}
