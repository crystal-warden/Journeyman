import { invoke } from "@tauri-apps/api/core";
import { SemanticRetriever, type SemanticIndex, type SemanticRagDeps } from "./semanticRag";
import { sha256Hex } from "./sha256";

/**
 * Bind the semantic retriever to this device: the Tauri embedder and the shipped content pack.
 *
 * Kept separate from `semanticRag.ts` so the retrieval logic stays free of Tauri and the browser —
 * that module is the part with decisions in it, and it should be testable without a shell.
 */

// The corpus and index are CONTENT-PACK artifacts; the shell learns their location when a pack
// loads (see packLoader). Defaults point at the default pack so a bare fetch still works in dev.
let CORPUS_URL = "/packs/rust-book/corpus.json";
let INDEX_URL = "/packs/rust-book/index.json";

/** Point retrieval at the active pack's corpus/index. Resets caches — a new pack is a new world. */
export function setRetrievalSource(corpusUrl: string, indexUrl: string): void {
  CORPUS_URL = corpusUrl;
  INDEX_URL = indexUrl;
  cachedIndex = null;
  cachedCorpusHash = null;
  // Drop the retriever singleton too, else it retains the previous pack's embedding vectors and
  // corpus in the JS heap for the app's lifetime. A new pack is a new world.
  retriever = null;
}

/** Resolved once per session — hashing 2.6 MB and decoding 1100 vectors is not per-question work. */
let cachedCorpusHash: Promise<string | null> | null = null;
let cachedIndex: Promise<SemanticIndex | null> | null = null;

export function tauriSemanticDeps(): SemanticRagDeps {
  return {
    embedQuery: async (text) => {
      try {
        return await invoke<number[] | null>("embed_query", { text });
      } catch {
        // No shell, or no model installed. Absence, not failure — fall back to lexical.
        return null;
      }
    },

    embedderId: async () => {
      try {
        const identity = await invoke<[string, number[]] | null>("embedder_identity");
        return identity ? identity[0] : null;
      } catch {
        return null;
      }
    },

    loadIndex: () => {
      if (!cachedIndex) {
        cachedIndex = fetch(INDEX_URL)
          .then((r) => (r.ok ? (r.json() as Promise<SemanticIndex>) : null))
          // A content pack with no index is a supported configuration, not an error: retrieval
          // falls back to the lexical signal and the mentor is unaffected.
          .catch(() => null);
      }
      return cachedIndex;
    },

    corpusHash: () => {
      if (!cachedCorpusHash) {
        // Hashed from the same bytes the indexer hashed — the file as served, not the parsed form,
        // because JSON round-tripping would produce a different digest for identical content.
        cachedCorpusHash = fetch(CORPUS_URL)
          .then((r) => (r.ok ? r.text() : null))
          .then((t) => (t === null ? null : sha256Hex(t)))
          .catch(() => null);
      }
      return cachedCorpusHash;
    },
  };
}

let retriever: SemanticRetriever | null = null;

/** The app's retriever. One instance, so the index is decoded once. */
export function getSemanticRetriever(): SemanticRetriever {
  if (!retriever) retriever = new SemanticRetriever(tauriSemanticDeps());
  return retriever;
}
