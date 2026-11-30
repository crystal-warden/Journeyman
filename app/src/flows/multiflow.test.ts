import { describe, it, expect, beforeEach } from "vitest";
import { getFlowKernel, resetFlowKernelForTests, type FlowKernel } from "./kernelClient";
import { flowForChapter, chapterIsTeachable, resetLessonCacheForTests } from "./registry";
import type { LoadedPack } from "../content/packLoader";
import { FLOW_PROGRESS_KEY, loadFlowPosition, saveFlowPosition, clearFlowPosition } from "./flowProgress";
import useGuidedFlowSrc from "../features/lesson/useGuidedFlow.ts?raw";

/**
 * The multi-flow contract: the kernel routes the flow it was HANDED, the registry resolves a
 * chapter to its lesson (or its deliberate absence), and a saved position survives a relaunch but
 * not a re-authored lesson.
 */

// A second flow whose node names deliberately COLLIDE with nothing and whose transitions differ
// from the bundled lesson, so routing against the wrong document is visible, not coincidental.
const OTHER_FLOW = `---
name: other_lesson
start: alpha
---

## alpha

**A different lesson.**

-> omega: on event cargo_run_passed

## omega

**Done.**
`;

describe("the kernel routes the flow it is handed", () => {
  beforeEach(() => resetFlowKernelForTests());

  async function kernel(): Promise<FlowKernel> {
    // Under vitest the native probe fails and the .mjs backend answers — the same selection the
    // browser makes.
    const k = await getFlowKernel();
    expect(k).not.toBeNull();
    return k!;
  }

  it("loadGraph parses exactly the handed text", async () => {
    const k = await kernel();
    const g = await k.loadGraph(OTHER_FLOW);
    expect(g.name).toBe("other_lesson");
    expect(g.start).toBe("alpha");
  });

  it("advance routes against the handed text", async () => {
    const k = await kernel();
    expect(await k.advance("alpha", "cargo_run_passed", OTHER_FLOW)).toBe("omega");
  });

  it("useGuidedFlow passes the active flow's text on every kernel call", () => {
    // Source pin for the plumbing the type system cannot see.
    expect(useGuidedFlowSrc).toContain("kernel.advance(from, event, flowText)");
    expect(useGuidedFlowSrc).toContain("kernel.loadGraph(flowText)");
  });
});

describe("registry resolution over a loaded pack", () => {
  const fakePack = (lessonsDir?: string): LoadedPack => ({
    manifest: {
      format: "journeyman-pack/1",
      id: "test-pack",
      name: "Test",
      version: "0.0.1",
      files: { corpus: "corpus.json", lessons_dir: lessonsDir },
    },
    baseUrl: "/packs/test-pack",
    chapters: [],
    contentBank: {},
    worklists: { teachable: ["ch1"], readingOnly: ["foreword"] },
    errorMap: {},
    portfolio: null,
    concepts: null,
    competencies: null,
  });

  beforeEach(() => {
    resetLessonCacheForTests();
  });

  it("fetches an authored lesson from the pack and caches it", async () => {
    let fetches = 0;
    (globalThis as { fetch: typeof fetch }).fetch = (async () => {
      fetches += 1;
      return new Response("---\nname: ch1\nstart: s\n---\n\n## s\nhi\n");
    }) as typeof fetch;
    const pack = fakePack("lessons/");
    const flow = await flowForChapter(pack, "ch1");
    expect(flow?.id).toBe("ch1");
    expect(flow?.text).toContain("start: s");
    // Position is saved under a pack-scoped key, so two packs sharing a chapter id never collide;
    // the id itself stays bare because it also names the lesson's files.
    expect(flow?.progressKey).toBe(`${pack.manifest.id}:ch1`);
    await flowForChapter(pack, "ch1");
    expect(fetches).toBe(1);
  });

  it("useGuidedFlow saves under the progress key and adopts a legacy position only on a hash match", () => {
    expect(useGuidedFlowSrc).toContain("const storeKey = flow?.progressKey ?? flowId;");
    // legacy lookup is by the bare id WITH the current docHash, so another pack's lesson never matches
    expect(useGuidedFlowSrc).toContain("const legacy = loadFlowPosition(flowId, hash);");
    expect(useGuidedFlowSrc).toContain("saveFlowPosition(storeAt, legacy);");
    expect(useGuidedFlowSrc).not.toMatch(/saveFlowPosition\(flowId,/);
  });

  it("a reading-only chapter deliberately has no flow — no fetch happens", async () => {
    (globalThis as { fetch: typeof fetch }).fetch = (async () => {
      throw new Error("must not fetch for reading-only");
    }) as typeof fetch;
    expect(await flowForChapter(fakePack("lessons/"), "foreword")).toBeNull();
  });

  it("a missing lesson resolves to null, never an invented fallback", async () => {
    (globalThis as { fetch: typeof fetch }).fetch = (async () =>
      new Response("<!doctype html>… dev-server index page", {
        status: 200,
      })) as typeof fetch;
    expect(await flowForChapter(fakePack("lessons/"), "ch1")).toBeNull();
  });

  it("no pack, no chapter, or no lessons dir all resolve to null", async () => {
    expect(await flowForChapter(null, "ch1")).toBeNull();
    expect(await flowForChapter(fakePack("lessons/"), undefined)).toBeNull();
    expect(await flowForChapter(fakePack(undefined), "ch1")).toBeNull();
  });

  it("teachability comes from the pack's own worklist", () => {
    expect(chapterIsTeachable(fakePack("lessons/"), "ch1")).toBe(true);
    expect(chapterIsTeachable(fakePack("lessons/"), "foreword")).toBe(false);
    expect(chapterIsTeachable(null, "ch1")).toBe(false);
  });
});

describe("flow-progress persistence", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    } as Storage;
  });

  const HASH = "a".repeat(64);

  it("round-trips a position, per flow", () => {
    saveFlowPosition("flow_a", {
      current: "step2",
      visited: ["step1", "step2"],
      docHash: HASH,
    });
    saveFlowPosition("flow_b", {
      current: "intro",
      visited: ["intro"],
      docHash: HASH,
    });
    expect(loadFlowPosition("flow_a", HASH)).toEqual({
      current: "step2",
      visited: ["step1", "step2"],
      docHash: HASH,
    });
    expect(loadFlowPosition("flow_b", HASH)?.current).toBe("intro");
  });

  it("a stale docHash invalidates the save — a re-authored lesson restarts", () => {
    saveFlowPosition("flow_a", {
      current: "step2",
      visited: ["step1", "step2"],
      docHash: HASH,
    });
    expect(loadFlowPosition("flow_a", "b".repeat(64))).toBeNull();
  });

  it("corrupt storage resets to nothing rather than crashing", () => {
    store.set(FLOW_PROGRESS_KEY, "{not json");
    expect(loadFlowPosition("flow_a", HASH)).toBeNull();
    store.set(FLOW_PROGRESS_KEY, JSON.stringify({ flow_a: { current: 7 } }));
    expect(loadFlowPosition("flow_a", HASH)).toBeNull();
  });

  it("clearing one flow leaves the others", () => {
    saveFlowPosition("flow_a", {
      current: "s",
      visited: ["s"],
      docHash: HASH,
    });
    saveFlowPosition("flow_b", {
      current: "t",
      visited: ["t"],
      docHash: HASH,
    });
    clearFlowPosition("flow_a");
    expect(loadFlowPosition("flow_a", HASH)).toBeNull();
    expect(loadFlowPosition("flow_b", HASH)?.current).toBe("t");
  });
});
