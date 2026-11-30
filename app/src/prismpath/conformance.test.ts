import { describe, it, expect } from "vitest";
import { parse, run, evalCondition, decodeVec, PredicateError } from "./prismpath.mjs";
import type { FlowGraph, Agent, Lock } from "./prismpath.mjs";
import predicatesJson from "./conformance/predicates.json";
import flowsJson from "./conformance/flows.json";
import lockedFlowsJson from "./conformance/locked_flows.json";

/**
 * Certify OUR VENDORED COPY of the kernel against the frozen conformance corpus — every test run.
 *
 * Upstream PrismPath certifies its own copies (Python ↔ .mjs ↔ Rust, three gates on every pytest
 * run). None of that says anything about the bytes vendored HERE: a formatter, a careless edit,
 * or a stale re-vendor would leave Journeyman running an uncertified kernel while upstream stays
 * green. This repo has been bitten by exactly that class twice (prettier rewrote the vendored
 * safety policy; the P1 layer hash split) — so the corpus is vendored beside the kernel and
 * replayed in the ordinary vitest gate. ~200 KB of committed spec is the price of the claim
 * "the kernel Journeyman ships is the kernel that was certified".
 *
 * The replay mirrors upstream's `run_vectors.mjs` exactly: three-valued predicate results, and
 * the `{path, stopped, pending_node, spawn}` contract over scripted worker outcomes.
 */

interface PredicateCase {
  cond: string;
  ctx: Record<string, unknown>;
  expect: boolean | string;
}

interface FlowCase {
  name: string;
  flow: string;
  script?: Record<string, unknown[]>;
  expect: {
    path: string[];
    stopped: string;
    pending_node?: string | null;
    spawn?: unknown;
  };
  start?: string;
  state?: unknown;
  maxSteps?: number;
}

/** Upstream's scripted agent: outcomes in visit order, last repeats, `__raise__` throws. */
function scriptedAgent(script: Record<string, unknown[]>): Agent {
  const used: Record<string, number> = {};
  return (node: string) => {
    const seq = script[node];
    if (seq === undefined) return { text: node };
    const i = used[node] || 0;
    used[node] = i + 1;
    const outcome = seq[Math.min(i, seq.length - 1)];
    if (outcome !== null && typeof outcome === "object" && "__raise__" in outcome) {
      throw new Error(String((outcome as { __raise__: unknown }).__raise__));
    }
    return outcome as ReturnType<Agent>;
  };
}

// The imported JSON gets a precise literal type that does not overlap the declared case shapes
// (e.g. `pending_node: null` vs `string | null`), so the cast routes through unknown — the JSON
// is the spec; the interfaces here only describe how this test reads it.
interface LockedFlowCase extends Omit<FlowCase, "expect"> {
  lock: Lock;
  embedMap?: Record<string, string>;
  humanFloor?: number | null;
  expect: {
    path: string[];
    stopped: string;
    pending_node?: string | null;
    would_pick?: string | null;
  };
}

const predicates = predicatesJson as unknown as { cases: PredicateCase[] };
const flows = flowsJson as unknown as { cases: FlowCase[] };
const lockedFlows = lockedFlowsJson as unknown as { cases: LockedFlowCase[] };

describe("the vendored kernel matches the frozen spec", () => {
  it(`passes all ${predicates.cases.length} predicate vectors`, () => {
    const failures: string[] = [];
    for (const c of predicates.cases) {
      let got: boolean | string;
      try {
        got = evalCondition(c.cond, c.ctx);
      } catch (e) {
        got = e instanceof PredicateError ? "ERROR" : `CRASH: ${String(e)}`;
      }
      if (got !== c.expect) {
        failures.push(`${JSON.stringify(c.cond)} -> expected ${JSON.stringify(c.expect)}, got ${JSON.stringify(got)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it(`passes all ${flows.cases.length} flow fixtures`, () => {
    const failures: string[] = [];
    for (const fx of flows.cases) {
      let got: unknown;
      try {
        const res = run(parse(fx.flow) as FlowGraph, scriptedAgent(fx.script ?? {}), {
          maxSteps: fx.maxSteps ?? 25,
          start: fx.start ?? null,
          state: fx.state ? JSON.parse(JSON.stringify(fx.state)) : null,
        });
        got = {
          path: res.path,
          stopped: res.stopped,
          pending_node: res.pending ? (res.pending.node ?? null) : null,
          spawn: res.pending ? (res.pending.spawn ?? null) : null,
        };
      } catch (e) {
        got = { error: String(e) };
      }
      const want = {
        path: fx.expect.path,
        stopped: fx.expect.stopped,
        pending_node: fx.expect.pending_node ?? null,
        spawn: fx.expect.spawn ?? null,
      };
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        failures.push(`${fx.name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it(`passes all ${lockedFlows.cases.length} P1 locked-routing fixtures`, () => {
    // The upgrade that added locked semantic routing (prismpath f994ddc) shipped its own frozen
    // corpus; replaying it here holds the SAME line as the P0 corpus above — the vendored bytes,
    // not upstream's, are what this certifies. Each fixture carries a synthetic lockfile and an
    // embedMap, so no real embedder is involved: routing must be a pure function of pinned data.
    const failures: string[] = [];
    for (const fx of lockedFlows.cases) {
      let got: unknown;
      try {
        const embedMap = fx.embedMap ?? {};
        const embed = (text: string): Float32Array => {
          const b64 = embedMap[text];
          if (b64) return decodeVec(b64);
          return new Float32Array(fx.lock.embedder.dim);
        };
        const res = run(parse(fx.flow) as FlowGraph, scriptedAgent(fx.script ?? {}), {
          maxSteps: fx.maxSteps ?? 25,
          start: fx.start ?? null,
          state: fx.state ? JSON.parse(JSON.stringify(fx.state)) : null,
          lock: fx.lock,
          embed,
          humanFloor: fx.humanFloor ?? null,
        });
        got = {
          path: res.path,
          stopped: res.stopped,
          pending_node: res.pending ? (res.pending.node ?? null) : null,
          would_pick: res.pending ? (res.pending.would_pick ?? null) : null,
        };
      } catch (e) {
        got = { error: String(e instanceof Error ? e.message : e) };
      }
      const want = {
        path: fx.expect.path,
        stopped: fx.expect.stopped,
        pending_node: fx.expect.pending_node ?? null,
        would_pick: fx.expect.would_pick ?? null,
      };
      if (JSON.stringify(got) !== JSON.stringify(want)) {
        failures.push(`${fx.name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
      }
    }
    expect(failures).toEqual([]);
  });
});
