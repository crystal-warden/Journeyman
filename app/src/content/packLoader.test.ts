import { describe, it, expect } from "vitest";
import {
  loadPack,
  packQualifiedChapterId,
  resolveInitialPack,
  getRememberedPack,
  safePackPath,
  mergePackLists,
  rebaseChapterAssets,
  discoverInstalledPacks,
  setRememberedPack,
  type LoadedPack,
} from "./packLoader";

/**
 * The pack loader's honesty contract: a missing or malformed pack is an EXPLICIT `none` state
 * with a human reason — never a silent fallback to invented content (the shell used to degrade
 * to a hardcoded two-chapter fake book). And the ledger's chapter identity is pack-qualified:
 * "studied ch04-01" is incomplete without whose ch04-01.
 */

function fetchStub(routes: Record<string, unknown>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    for (const [suffix, body] of Object.entries(routes)) {
      if (url.endsWith(suffix)) {
        return new Response(JSON.stringify(body), { status: 200 });
      }
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
}

const MANIFEST = {
  format: "journeyman-pack/1",
  id: "test-pack",
  name: "Test Pack",
  version: "2.1.0",
  files: { corpus: "corpus.json", worklists: "worklists.json" },
};

describe("loadPack", () => {
  it("loads a well-formed pack", async () => {
    globalThis.fetch = fetchStub({
      "manifest.json": MANIFEST,
      "corpus.json": [{ id: "ch1", title: "One", content: "<p>x</p>" }],
      "worklists.json": { teachable: ["ch1"], readingOnly: [] },
    });
    const state = await loadPack("test-pack");
    expect(state.status).toBe("ready");
    if (state.status === "ready") {
      expect(state.pack.chapters).toHaveLength(1);
      expect(state.pack.worklists.teachable).toEqual(["ch1"]);
    }
  });

  it("loads the concept ledger when the pack has one, and has none otherwise", async () => {
    const routes = {
      "manifest.json": MANIFEST,
      "corpus.json": [{ id: "ch1", title: "One", content: "<p>x</p>" }],
    };
    globalThis.fetch = fetchStub({
      ...routes,
      "concepts.json": { concepts: [{ id: "c", name: "C", section: "ch1" }] },
    });
    const withLedger = await loadPack("test-pack");
    expect(withLedger.status === "ready" && withLedger.pack.concepts).toEqual([{ id: "c", name: "C", section: "ch1" }]);
    globalThis.fetch = fetchStub(routes);
    const without = await loadPack("test-pack");
    expect(without.status === "ready" && without.pack.concepts).toBeNull();
  });

  it("no pack at all is an explicit, explained state", async () => {
    globalThis.fetch = fetchStub({});
    const state = await loadPack("missing");
    expect(state.status).toBe("none");
    if (state.status === "none") {
      expect(state.reason).toContain("no content pack");
    }
  });

  it("a pack in a format this shell does not speak is refused, not guessed at", async () => {
    globalThis.fetch = fetchStub({
      "manifest.json": { ...MANIFEST, format: "somebody-elses-pack/9" },
    });
    const state = await loadPack("test-pack");
    expect(state.status).toBe("none");
    if (state.status === "none") {
      expect(state.reason).toContain("format");
    }
  });

  it("a manifest that names a path outside the pack is refused before anything is fetched", async () => {
    const fetched: string[] = [];
    const inner = fetchStub({
      "manifest.json": { ...MANIFEST, files: { corpus: "../other-pack/corpus.json" } },
      "corpus.json": [{ id: "ch1", title: "One", content: "<p>x</p>" }],
    });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetched.push(String(input));
      return inner(input);
    }) as typeof fetch;
    const state = await loadPack("test-pack");
    expect(state.status).toBe("none");
    if (state.status === "none") expect(state.reason).toContain("files.corpus");
    expect(fetched.some((u) => u.includes("other-pack"))).toBe(false);

    globalThis.fetch = fetchStub({
      "manifest.json": { ...MANIFEST, toolchain: { kind: "rust", bundle_dir: "/abs" } },
      "corpus.json": [{ id: "ch1", title: "One", content: "<p>x</p>" }],
    });
    const tcState = await loadPack("test-pack");
    expect(tcState.status).toBe("none");
    if (tcState.status === "none") expect(tcState.reason).toContain("toolchain.bundle_dir");
  });

  it("a pack whose declared id differs from its directory is refused", async () => {
    globalThis.fetch = fetchStub({
      "manifest.json": { ...MANIFEST, id: "another-pack" },
      "corpus.json": [{ id: "ch1", title: "One", content: "<p>x</p>" }],
    });
    const state = await loadPack("test-pack");
    expect(state.status).toBe("none");
    if (state.status === "none") expect(state.reason).toContain("another-pack");
    expect((await loadPack("../escape")).status).toBe("none");
  });

  it("safePackPath matches the native rule", () => {
    for (const ok of ["corpus.json", "lessons", "portfolio/index.json", ".cargo/config.toml"]) {
      expect(safePackPath(ok), ok).toBe(true);
    }
    for (const bad of ["", "/abs", "../x", "a/../b", "a//b", "./a", "C:/x", "a\\b", 3, null]) {
      expect(safePackPath(bad), String(bad)).toBe(false);
    }
  });

  it("a manifest whose corpus is missing or empty is a none state", async () => {
    globalThis.fetch = fetchStub({ "manifest.json": MANIFEST });
    expect((await loadPack("test-pack")).status).toBe("none");
    globalThis.fetch = fetchStub({
      "manifest.json": MANIFEST,
      "corpus.json": [],
    });
    expect((await loadPack("test-pack")).status).toBe("none");
  });
});

describe("packQualifiedChapterId", () => {
  const pack = {
    manifest: MANIFEST,
    baseUrl: "/packs/test-pack",
    chapters: [],
    contentBank: {},
    worklists: { teachable: [], readingOnly: [] },
  } as unknown as LoadedPack;

  it("binds pack id and version into the ledger's chapter identity", () => {
    expect(packQualifiedChapterId(pack, "ch04-01")).toBe("test-pack@2.1.0:ch04-01");
  });

  it("degrades honestly without a pack or chapter", () => {
    expect(packQualifiedChapterId(null, "ch04-01")).toBe("ch04-01");
    expect(packQualifiedChapterId(pack, undefined)).toBe("test-pack@2.1.0:unknown");
  });
});

describe("resolveInitialPack precedence", () => {
  const packs = [
    { id: "rust-book", name: "Rust Book" },
    { id: "python-book", name: "Python Book" },
  ];

  it("prioritizes remembered pack if still installed", () => {
    expect(resolveInitialPack(packs, "python-book", "rust-book")).toBe("python-book");
    expect(resolveInitialPack(packs, "rust-book", undefined)).toBe("rust-book");
  });

  it("falls back to env default when remembered pack is no longer installed", () => {
    expect(resolveInitialPack(packs, "go-book", "python-book")).toBe("python-book");
  });

  it("falls back to single installed pack when remembered pack is no longer installed and no env default", () => {
    const single = [{ id: "rust-book", name: "Rust Book" }];
    expect(resolveInitialPack(single, "go-book", undefined)).toBe("rust-book");
  });

  it("honors env default when no remembered choice exists", () => {
    expect(resolveInitialPack(packs, null, "python-book")).toBe("python-book");
  });

  it("returns single pack when only one pack is installed and no choice exists", () => {
    const single = [{ id: "rust-book", name: "Rust Book" }];
    expect(resolveInitialPack(single, null, undefined)).toBe("rust-book");
  });

  it("returns null (Library) when several packs are installed and no choice exists", () => {
    expect(resolveInitialPack(packs, null, undefined)).toBe(null);
    expect(resolveInitialPack(packs, null, "uninstalled-pack")).toBe(null);
  });

  it("handles storage throwing gracefully when reading/writing remembered pack", () => {
    const originalStorage = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        getItem: () => {
          throw new Error("Storage disabled");
        },
        setItem: () => {
          throw new Error("Storage disabled");
        },
      },
      writable: true,
      configurable: true,
    });

    try {
      expect(getRememberedPack()).toBe(null);
      expect(() => setRememberedPack("rust-book")).not.toThrow();
    } finally {
      Object.defineProperty(globalThis, "localStorage", {
        value: originalStorage,
        writable: true,
        configurable: true,
      });
    }
  });
});

describe("a pack's requires_app minimum", () => {
  const routes = (requires_app?: string) => ({
    "manifest.json": { ...MANIFEST, requires_app },
    "corpus.json": [{ id: "ch1", title: "One", content: "<p>x</p>" }],
    "worklists.json": { teachable: [], readingOnly: [] },
  });

  it("refuses a pack built for a newer app, with a sentence the learner can act on", async () => {
    globalThis.fetch = fetchStub(routes("1.2.0"));
    const state = await loadPack("test-pack", "/packs/test-pack", "1.1.9");
    expect(state.status).toBe("none");
    expect(state.status === "none" && state.reason).toBe(
      "Test Pack needs Journeyman 1.2.0 or newer, and this is 1.1.9. Update Journeyman, then open the pack again.",
    );
  });

  it("loads it on a new enough app, and when the app version is unknown", async () => {
    globalThis.fetch = fetchStub(routes("1.2.0"));
    expect((await loadPack("test-pack", "/packs/test-pack", "1.2.0")).status).toBe("ready");
    expect((await loadPack("test-pack")).status).toBe("ready");
  });
});

describe("installed packs", () => {
  it("merges placed and installed packs, each with where it is served; placed wins a tie", () => {
    const merged = mergePackLists(
      [{ id: "rust-book", name: "Placed" }],
      [
        { id: "rust-book", name: "Installed" },
        { id: "python", name: "Py" },
      ],
      "jmpack://localhost",
    );
    expect(merged).toEqual([
      { id: "rust-book", name: "Placed", baseUrl: "/packs/rust-book" },
      { id: "python", name: "Py", baseUrl: "jmpack://localhost/python" },
    ]);
    // The newer copy wins: a seed or an update replaces an older pack built into the app; a tie keeps the placed one.
    const versioned = mergePackLists(
      [
        { id: "python", name: "Placed", version: "0.9.0-alpha+20261016.71e8fb7" },
        { id: "rust", name: "Placed", version: "2.0.0" },
      ],
      [
        { id: "python", name: "Seed", version: "0.9.0-alpha+20261017.c7171ba" },
        { id: "rust", name: "Old", version: "1.9.0" },
      ],
      "jmpack://localhost",
    );
    expect(versioned.map((p) => [p.id, p.name, p.baseUrl])).toEqual([
      ["python", "Seed", "jmpack://localhost/python"],
      ["rust", "Placed", "/packs/rust"],
    ]);
    // Outside the desktop app there is no installed source.
    expect(mergePackLists([], [{ id: "python", name: "Py" }], null)).toEqual([]);
  });

  it("discovery outside Tauri lists the placed packs only, at /packs/", async () => {
    globalThis.fetch = fetchStub({
      "/packs/index.json": {
        packs: [
          { id: "test-pack", name: "T" },
          { id: "../bad", name: "B" },
        ],
      },
    });
    expect(await discoverInstalledPacks()).toEqual([{ id: "test-pack", name: "T", baseUrl: "/packs/test-pack" }]);
  });

  it("loads an installed pack from its own base and rebases corpus images onto it", async () => {
    const fetched: string[] = [];
    const inner = fetchStub({
      "manifest.json": MANIFEST,
      "corpus.json": [{ id: "ch1", title: "One", content: '<img src="/packs/test-pack/img/a.svg">' }],
    });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetched.push(String(input));
      return inner(input);
    }) as typeof fetch;
    const state = await loadPack("test-pack", "jmpack://localhost/test-pack");
    expect(state.status).toBe("ready");
    expect(fetched.every((u) => u.startsWith("jmpack://localhost/test-pack/"))).toBe(true);
    if (state.status === "ready") {
      expect(state.pack.baseUrl).toBe("jmpack://localhost/test-pack");
      expect(state.pack.chapters[0].content).toBe('<img src="jmpack://localhost/test-pack/img/a.svg">');
    }
  });

  it("leaves a placed pack's chapters untouched", () => {
    const chapters = [{ id: "c", title: "C", content: '<img src="/packs/p/img/x.png">' }];
    expect(rebaseChapterAssets(chapters as never, "p", "/packs/p")).toBe(chapters);
  });
});
