import { describe, it, expect } from "vitest";
import type { Chapter } from "../types";
import {
  SemanticRetriever,
  SemanticRetrievalStatus,
  stripHtml,
  type SemanticIndex,
  type SemanticRagDeps,
} from "./semanticRag";

/**
 * The topicality/scope retrieval tier.
 *
 * The interesting cases are all failures, because the success case is just a dot product. What has
 * to hold is that every way this can be wrong ends up FALLING BACK rather than reporting a confident
 * score computed from something it should not have trusted.
 */

const EMBEDDER = "BAAI/bge-small-en-v1.5|candle|f32";
const DIM = 4;

const chapters: Chapter[] = [
  {
    id: "ch-own",
    title: "Ownership",
    content: "<p>Ownership moves a value.</p>",
  },
  {
    id: "ch-err",
    title: "Errors",
    content: "<p>Result and the question mark operator.</p>",
  },
];

/** Build a tiny index by hand: two unit vectors in 4-space, one per chapter. */
function makeIndex(over: Partial<SemanticIndex> = {}): SemanticIndex {
  const vectors = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0]);
  const bytes = new Uint8Array(vectors.buffer);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return {
    version: 1,
    embedder_id: EMBEDDER,
    query_instruction: "Represent this sentence for searching relevant passages: ",
    corpus_sha256: "cafe".repeat(16),
    chunk_chars: 1200,
    overlap_chars: 200,
    breadcrumb: true,
    dim: DIM,
    chapters: ["ch-own", "ch-err"],
    plain_sha256: [
      "615d5739b84b2a536b8525bfaf270aa4b314fa40b85cfeee9a18070f237331af",
      "a3bb9e1fa47e2896cd6b4660bcb2eef6d0896cefd99a18bfcacd09c68192ef95",
    ],
    chunks: [
      { c: 0, s: 0, e: 24 },
      { c: 1, s: 0, e: 40 },
    ],
    vectors: btoa(bin),
    ...over,
  };
}

function deps(over: Partial<SemanticRagDeps> = {}): SemanticRagDeps {
  return {
    embedQuery: async () => [1, 0, 0, 0],
    embedderId: async () => EMBEDDER,
    loadIndex: async () => makeIndex(),
    corpusHash: async () => makeIndex().corpus_sha256,
    ...over,
  };
}

describe("semantic retrieval, when it runs", () => {
  it("picks the chapter whose passage the query is nearest to", async () => {
    const r = new SemanticRetriever(deps());
    const out = await r.retrieve("how does moving a value work", chapters);

    expect(out.status).toBe(SemanticRetrievalStatus.ACTIVE);
    expect(out.chapter.id).toBe("ch-own");
    expect(out.semanticScore).toBeCloseTo(1, 5);
    expect(out.excerpt).toBe("Ownership moves a value.");
  });

  it("reports the second chapter when the query points there instead", async () => {
    const r = new SemanticRetriever(deps({ embedQuery: async () => [0, 1, 0, 0] }));
    const out = await r.retrieve("how do I handle a failure", chapters);
    expect(out.chapter.id).toBe("ch-err");
  });

  it("never quotes a chapter the caller left out, even when its passage is the nearest", async () => {
    // The query points at ch-own, but ch-own is past the pack's free sample, so only ch-err is handed in.
    const r = new SemanticRetriever(deps());
    const out = await r.retrieve("how does moving a value work", [chapters[1]]);
    expect(out.chapter.id).toBe("ch-err");
    expect(out.excerpt).not.toBe("Ownership moves a value.");
    // The score is the open chapter's passage, not the locked one's perfect match.
    expect(out.semanticScore).toBeCloseTo(0, 5);
  });

  it("still carries the lexical signal, so both tiers are always comparable", async () => {
    const r = new SemanticRetriever(deps());
    const out = await r.retrieve("ownership", chapters);
    // The floor figure is computed on every device; a threshold chosen without it would not
    // transfer to the tier that only ever produces it.
    expect(out.perWord).toBeGreaterThan(0);
    expect(out.queryWords).toBe(1);
  });

  it("attributes the hit to its section when the index carries headings (v2)", async () => {
    const r = new SemanticRetriever(
      deps({
        loadIndex: async () =>
          makeIndex({
            version: 2,
            headings: ["Ownership > What Is Ownership?", "Errors > panic!"],
            chunks: [
              { c: 0, s: 0, e: 24, h: 0 },
              { c: 1, s: 0, e: 40, h: 1 },
            ],
          }),
      }),
    );
    const out = await r.retrieve("how does moving a value work", chapters);
    expect(out.section).toBe("Ownership > What Is Ownership?");
  });

  it("returns section null for a v1 index rather than inventing one", async () => {
    const r = new SemanticRetriever(deps());
    const out = await r.retrieve("how does moving a value work", chapters);
    expect(out.section).toBeNull();
  });
});

describe("semantic retrieval falls back rather than guessing", () => {
  const cases: [string, Partial<SemanticRagDeps>, string][] = [
    ["no index shipped with the content pack", { loadIndex: async () => null }, SemanticRetrievalStatus.NO_INDEX],
    [
      "no embedder on this device (the floor tier)",
      { embedderId: async () => null },
      SemanticRetrievalStatus.NO_EMBEDDER,
    ],
    [
      "the index was built by a different embedder",
      { embedderId: async () => "BAAI/bge-base-en-v1.5|candle|f32" },
      SemanticRetrievalStatus.EMBEDDER_MISMATCH,
    ],
    [
      // The one that fails PLAUSIBLY: content edited without reindexing leaves vectors describing
      // text that is no longer there. Every score stays in range and every one of them is wrong.
      "the index is stale for this content",
      { corpusHash: async () => "beef".repeat(16) },
      SemanticRetrievalStatus.CORPUS_MISMATCH,
    ],
    [
      "the embedder is installed but the query call fails",
      {
        embedQuery: async () => {
          throw new Error("model file truncated");
        },
      },
      SemanticRetrievalStatus.NO_EMBEDDER,
    ],
  ];

  for (const [name, override, expected] of cases) {
    it(`falls back to lexical when ${name}`, async () => {
      const r = new SemanticRetriever(deps(override));
      const out = await r.retrieve("how does ownership work", chapters);

      expect(out.status).toBe(expected);
      // No semantic score is offered — the absence is explicit, not a zero that reads like a signal.
      expect(out.semanticScore).toBeNull();
      expect(out.excerpt).toBeNull();
      // And the lexical result is intact, so the mentor behaves exactly as it did before this tier
      // existed. Losing the enhancement costs nothing that was promised.
      expect(out.chapter.id).toBe("ch-own");
      expect(out.perWord).toBeGreaterThan(0);
    });
  }
});

describe("the excerpt is withheld when the offsets cannot be trusted", () => {
  /**
   * The score and the quotation have different dependencies, and the test pins that.
   *
   * A score comes from the index vectors and is valid whatever this side does with HTML. An excerpt
   * is a slice at a character offset, so it is only meaningful if both languages agree on what the
   * plain text is. When they cannot be shown to agree, the honest output is a score with no quote —
   * not a quote that is silently off by a few characters.
   */
  it("returns the score but no excerpt when a chapter's digest does not match", async () => {
    const r = new SemanticRetriever(
      deps({
        loadIndex: async () => makeIndex({ plain_sha256: ["00".repeat(32), "00".repeat(32)] }),
      }),
    );
    const out = await r.retrieve("how does moving a value work", chapters);

    expect(out.status).toBe(SemanticRetrievalStatus.ACTIVE);
    expect(out.semanticScore).toBeCloseTo(1, 5);
    expect(out.excerpt).toBeNull();
  });

  it("offers no excerpt from an index built before the check existed", async () => {
    const r = new SemanticRetriever(deps({ loadIndex: async () => makeIndex({ plain_sha256: undefined }) }));
    const out = await r.retrieve("how does moving a value work", chapters);
    expect(out.semanticScore).toBeCloseTo(1, 5);
    expect(out.excerpt).toBeNull();
  });
});

describe("stripHtml", () => {
  it("matches the offsets the Rust indexer wrote", () => {
    // The excerpt is sliced by character offset, so the two implementations must agree on what the
    // plain text IS. Tags become a space and runs of whitespace collapse — same as `plain_text`.
    expect(stripHtml("<p><h2>Hello</h2></p><p>World</p>")).toBe("Hello World");
    expect(stripHtml("a &amp; b &lt;c&gt;")).toBe("a & b <c>");
    expect(stripHtml("  spaced   out  ")).toBe("spaced out");
  });
});
