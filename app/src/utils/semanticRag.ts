import type { Chapter } from "../types";
import { retrieveWithScore, type Retrieval } from "./rag";
import { sha256Hex } from "./sha256";

/**
 * Semantic retrieval for the topicality/scope layer — the tier-conditional half.
 *
 * The same two-tier shape as the safety boundary, for the same reason. The LEXICAL signal in
 * `rag.ts` is the floor: deterministic, model-free, identical on every device including the 8 GB
 * tier. This is the enhancement above it — better at the thing lexical matching is worst at, which
 * is a learner who asks about a concept without using the book's vocabulary for it ("how do I give
 * away a value" never says *move*, and lexical retrieval scores it near zero).
 *
 * It needs the embedder AND a prebuilt index, so it is absent on the floor tier. When absent this
 * falls back to the lexical signal rather than failing — a scope signal that disappears leaves the
 * mentor exactly as it was, and no claim rests on this layer.
 *
 * WHAT THIS IS NOT
 * ----------------
 * Not a safety control. Safety is the statutory floor in `guard/`, which denies. This only ever
 * measures "how well does the book cover this", which should redirect, never refuse — and today does
 * not even do that: like the lexical signal it is RECORDED, not acted on, because the threshold that
 * separates "off-topic" from "on-topic but oddly worded" has to be chosen from real data. Guessing
 * one and shipping it is how you get a tutor that stonewalls legitimate questions. `coverage.ts`
 * collects both signals so the choice can be made from the distribution.
 */

/** The shipped index, as written by `src-tauri/examples/index_corpus.rs`. */
export interface SemanticIndex {
  version: number;
  embedder_id: string;
  query_instruction: string;
  corpus_sha256: string;
  chunk_chars: number;
  overlap_chars: number;
  breadcrumb: boolean;
  dim: number;
  chapters: string[];
  /** v2: interned "Chapter > Section" paths; `chunks[].h` indexes here. Absent in v1 indexes. */
  headings?: string[];
  /** sha256 of each chapter's plain text, in `chapters` order. See `verifiedExcerpt`. */
  plain_sha256?: string[];
  chunks: { c: number; s: number; e: number; h?: number }[];
  vectors: string;
}

/** Why semantic retrieval is or is not running. Recorded, so absence is legible in the data. */
export const SemanticRetrievalStatus = {
  ACTIVE: "active",
  NO_EMBEDDER: "unavailable: no embedder on this device",
  NO_INDEX: "unavailable: no index shipped with this content",
  EMBEDDER_MISMATCH: "unavailable: index built by a different embedder",
  CORPUS_MISMATCH: "unavailable: index is stale for this content",
} as const;

export type SemanticRetrievalStatusValue = (typeof SemanticRetrievalStatus)[keyof typeof SemanticRetrievalStatus];

export interface SemanticRetrieval extends Retrieval {
  /** Cosine of the query against the best chunk, in roughly 0..1. Absent when P1-retrieval is off. */
  semanticScore: number | null;
  /** The matched passage, for grounding — a chunk rather than a whole 44 000-char chapter. */
  excerpt: string | null;
  /**
   * The "Chapter > Section" path of the matched chunk (v2 indexes). Section-grained attribution
   * was the measured design in the retrieval benchmark, and its absence is what made the first
   * hands-on test's `Option` retrieval miss invisible: a chapter-grained citation cannot show
   * WHICH section matched, so a wrong-section hit looks the same as a right one.
   */
  section: string | null;
  status: SemanticRetrievalStatusValue;
}

function decodeVectors(b64: string, dim: number): Float32Array[] {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const floats = new Float32Array(bytes.buffer);
  const out: Float32Array[] = [];
  for (let i = 0; i + dim <= floats.length; i += dim) {
    out.push(floats.subarray(i, i + dim));
  }
  return out;
}

/**
 * Both sides are unit-length — the index stores L2-normalized vectors and so does the query path —
 * so the dot product IS the cosine. This is stated rather than assumed because assuming it is how
 * the P1 centroids came to be scored 1/‖c‖ too low.
 */
function dot(a: number[], b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < b.length; i++) s += a[i] * b[i];
  return s;
}

export interface SemanticRagDeps {
  /** Embed a retrieval query — instruction-prefixed, matching how the index was built. */
  embedQuery: (text: string) => Promise<number[] | null>;
  /**
   * The installed embedder's identity, or null when there is none.
   *
   * Asked for explicitly rather than inferred from a successful embed: "something answered" is not
   * the same claim as "the thing that answered is the one this index was built with".
   */
  embedderId: () => Promise<string | null>;
  /** The shipped index, or null when this content pack has none. */
  loadIndex: () => Promise<SemanticIndex | null>;
  /** sha256 of the corpus the chapters came from, to detect a stale index. */
  corpusHash: () => Promise<string | null>;
}

/**
 * A retriever that verifies before it trusts, and falls back to lexical when it cannot.
 *
 * The verification is the same triple as P1's: an embedder exists, it is the one the artifact was
 * built with, and the artifact matches what it claims to describe. A stale index is the interesting
 * case — content edited without reindexing leaves vectors that describe text that is no longer
 * there, and every score computed from them is quietly wrong. Cheap to detect, so it is detected.
 */
export class SemanticRetriever {
  private deps: SemanticRagDeps;
  private prepared: Promise<{
    index: SemanticIndex;
    vectors: Float32Array[];
  } | null> | null = null;
  status: SemanticRetrievalStatusValue = SemanticRetrievalStatus.NO_INDEX;

  constructor(deps: SemanticRagDeps) {
    this.deps = deps;
  }

  /** Resolved once. The index is ~2 MB of base64; decoding it per question would be wasteful. */
  private prepare() {
    if (!this.prepared) this.prepared = this.doPrepare();
    return this.prepared;
  }

  private async doPrepare() {
    const index = await this.deps.loadIndex();
    if (!index) {
      this.status = SemanticRetrievalStatus.NO_INDEX;
      return null;
    }

    const expectedEmbedder = await this.deps.embedderId();
    if (!expectedEmbedder) {
      this.status = SemanticRetrievalStatus.NO_EMBEDDER;
      return null;
    }
    if (expectedEmbedder !== index.embedder_id) {
      this.status = SemanticRetrievalStatus.EMBEDDER_MISMATCH;
      return null;
    }

    const hash = await this.deps.corpusHash();
    if (hash && hash !== index.corpus_sha256) {
      // The index describes text that is no longer on disk. Its scores would be plausible and wrong.
      this.status = SemanticRetrievalStatus.CORPUS_MISMATCH;
      return null;
    }

    this.status = SemanticRetrievalStatus.ACTIVE;
    return { index, vectors: decodeVectors(index.vectors, index.dim) };
  }

  /**
   * Retrieve with both signals.
   *
   * The lexical result is computed unconditionally and returned as the base, so the caller gets the
   * same shape whether or not the semantic tier ran. When it does run, the best-matching CHUNK
   * decides the chapter and supplies the excerpt — a 1200-char passage grounds a mentor answer far
   * better than a 44 000-char chapter that will be truncated by whatever reads it next.
   */
  async retrieve(query: string, chapters: Chapter[]): Promise<SemanticRetrieval> {
    const lexical = retrieveWithScore(query, chapters);
    const base: SemanticRetrieval = {
      ...lexical,
      semanticScore: null,
      excerpt: null,
      section: null,
      status: this.status,
    };

    const ready = await this.prepare();
    if (!ready) return { ...base, status: this.status };

    // A query that cannot be embedded is the same outcome as no embedder: fall back to lexical.
    const vec = await this.deps.embedQuery(query).catch(() => null);
    if (!vec) {
      this.status = SemanticRetrievalStatus.NO_EMBEDDER;
      return { ...base, status: this.status };
    }

    // Only passages from the chapters the caller handed in: a chapter left out (one past a pack's free
    // sample, content/sample.ts) must not be quoted to the learner through the mentor.
    const allowed = new Set(chapters.map((c) => c.id));
    let bestIdx = -1;
    let bestScore = -1;
    for (let i = 0; i < ready.vectors.length; i++) {
      if (!allowed.has(ready.index.chapters[ready.index.chunks[i].c])) continue;
      const s = dot(vec, ready.vectors[i]);
      if (s > bestScore) {
        bestScore = s;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) return { ...base, status: this.status };

    const chunk = ready.index.chunks[bestIdx];
    const chapterId = ready.index.chapters[chunk.c];
    const chapter = chapters.find((c) => c.id === chapterId) ?? lexical.chapter;

    return {
      ...base,
      chapter,
      semanticScore: bestScore,
      excerpt: await verifiedExcerpt(chapter, chunk, ready.index),
      section: chunk.h !== undefined ? (ready.index.headings?.[chunk.h] ?? null) : null,
      status: SemanticRetrievalStatus.ACTIVE,
    };
  }
}

/**
 * Slice the matched passage out of the chapter — but only if the offsets are known to line up.
 *
 * The index stores offsets rather than the text itself: the chunks ARE the corpus, and shipping both
 * would double a 2 MB artifact to say the same thing twice. The catch is that the offsets are into
 * the plain-text form, so this HAS to strip HTML exactly the way `plain_text` in `index_corpus.rs`
 * did — and the two are not guaranteed to agree for free. Rust's `split_whitespace` counts U+0085 as
 * whitespace where JavaScript's `\s` does not; `\s` counts U+FEFF where Rust does not. On a corpus
 * containing either, every excerpt would slide by a few characters and still look like a plausible
 * passage, which is the kind of wrong that never gets reported.
 *
 * So the indexer publishes a digest per chapter and this checks it. On a mismatch there is no
 * excerpt — the SCORE is still returned, because it comes from the index vectors and does not depend
 * on this agreement at all. Only the quotation is withheld, and the caller falls back to the chapter.
 */
async function verifiedExcerpt(
  chapter: Chapter,
  chunk: { c: number; s: number; e: number },
  index: SemanticIndex,
): Promise<string | null> {
  const plain = stripHtml(chapter.content);
  const expected = index.plain_sha256?.[chunk.c];

  // An index without digests predates the check. Trusting it silently is what the check exists to
  // avoid, so no excerpt is offered — the score is unaffected.
  if (!expected) return null;

  if ((await sha256Hex(plain)) !== expected) return null;

  return plain.slice(chunk.s, chunk.e);
}

/** Mirrors `plain_text` in `index_corpus.rs` — the offsets are only meaningful against the same form. */
export function stripHtml(html: string): string {
  let out = "";
  let inTag = false;
  for (const ch of html) {
    if (ch === "<") inTag = true;
    else if (ch === ">") {
      inTag = false;
      out += " ";
    } else if (!inTag) out += ch;
  }
  return out
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}
