import { describe, it, expect } from "vitest";
import { parse } from "../prismpath/prismpath.mjs";
import type { FlowGraph } from "../prismpath/prismpath.mjs";

// @ts-expect-error -- plain .mjs module, typed only where consumed
import { serializeFlowGraph } from "../../scripts/lib/serialize_flow_graph.mjs";
const worklistModules = import.meta.glob<{
  teachable: string[];
  readingOnly: string[];
}>("../../public/packs/rust-book/worklists.json", {
  import: "default",
  eager: true,
});
const worklists = Object.values(worklistModules)[0] ?? {
  teachable: [],
  readingOnly: [],
};

/**
 * PACK CERTIFICATION (rust-book), replayed in this repo's gate while the pack is developed here.
 *
 * The lessons are pack DATA, not shell source — nothing in `src/` imports them. This suite
 * certifies the pack's lesson set against the vendored kernel exactly as `flows:validate` wrote
 * the goldens; the native kernel casts the second vote in `flows.rs`. When the pack moves to its
 * own repository this suite moves with it. In a pack-less checkout (the shell acid test) every
 * glob below is empty and the suite passes vacuously — a bare shell has nothing to certify.
 */

const lessonTexts = import.meta.glob<string>("../../public/packs/rust-book/lessons/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});
const goldens = import.meta.glob<unknown>("../../public/packs/rust-book/lessons/*.expected.json", {
  import: "default",
  eager: true,
});

const idOf = (path: string) =>
  path
    .split("/")
    .pop()!
    .replace(/\.[^/]*$/, "");
const goldenIds = new Set(
  Object.keys(goldens).map((p) =>
    p
      .split("/")
      .pop()!
      .replace(/\.expected\.json$/, ""),
  ),
);
const authoredIds = Object.keys(lessonTexts).map(idOf);

describe("rust-book pack lessons", () => {
  it("every lesson serializes to its golden through the .mjs kernel", () => {
    for (const [path, text] of Object.entries(lessonTexts)) {
      const id = idOf(path);
      const golden = Object.entries(goldens).find(([p]) => p.endsWith(`/${id}.expected.json`))?.[1];
      expect(golden, `${id} has no golden — run flows:validate`).toBeDefined();
      expect(serializeFlowGraph(parse(text) as FlowGraph), `${id} drifted from its golden`).toEqual(golden);
    }
  });

  it("every golden still has its lesson", () => {
    const lessonIds = new Set(authoredIds);
    for (const id of goldenIds) {
      expect(lessonIds.has(id), `orphan golden ${id}.expected.json`).toBe(true);
    }
  });

  it("authored lessons stay inside the pack's teachable worklist", () => {
    for (const id of authoredIds) {
      expect(worklists.teachable, `${id} is authored but not teachable`).toContain(id);
      expect(worklists.readingOnly, `${id} is authored AND reading-only — contradiction`).not.toContain(id);
    }
  });

  it("the worklist partition is disjoint", () => {
    const overlap = worklists.teachable.filter((id: string) => worklists.readingOnly.includes(id));
    expect(overlap).toEqual([]);
  });
});
