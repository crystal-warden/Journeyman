/**
 * The lesson detour SUGGESTION layer.
 *
 * Flow documents stay 100% deterministic; the
 * semantic-ness lives here. When a learner types free text mid-lesson (chat, terminal, IDE), this
 * proposes a detour — and the learner CONFIRMS it (confirm-mode default). Two engines, one lesson:
 *
 *   - FLOOR tier (every device): a pure lookup over the pack's curated question corpus. The learner
 *     picks a curated question, or their text lexically matches one — no embedder, floor-legal by
 *     construction. This is also the browser/preview path.
 *   - CAPABLE tier (embedder + fingerprint match): the learner's own text is embedded and routed
 *     against the SAME lock via the vendored kernel's `lockedRoute` — the certified routing
 *     function, injected here rather than reimplemented (never fork a vendored contract).
 *
 * `humanFloor` is flag-mode in v1: a below-floor score is REPORTED (so the threshold can be chosen
 * from field data), and the suggestion is marked low-confidence rather than silently taken.
 */

import type { LessonLock } from "./lock";
import { lockDetours } from "./lock";

/** One detour's curated question set — the floor lookup table, shipped in the pack. */
export interface DetourCorpus {
  detourId: string;
  gloss: string;
  questions: string[];
}

/** The kernel's locked-routing result shape (from `lockedRoute`). */
export interface RouteDecision {
  target: string;
  info: { score: number; margin: number; sims: Record<string, number> };
}

/** A locked router — the vendored kernel's `lockedRoute`, injected for testability + build-gating. */
export type LockedRouter = (
  text: string,
  semEdges: [string, string][],
  lock: LessonLock,
  embed: (t: string) => Float32Array | number[],
) => RouteDecision;

export interface Suggestion {
  detourId: string;
  /** Routing confidence (cosine) and lead over the runner-up. */
  score: number;
  margin: number;
  /** Below the humanFloor: keep it as a low-confidence hint, do not auto-take. Flag-mode. */
  belowFloor: boolean;
  /** Which engine produced it — recorded in the ledger so a semantic advance is visibly semantic. */
  via: "curated" | "locked";
}

const WORD = /[a-z0-9]+/g;
const STOP = new Set([
  "the",
  "a",
  "an",
  "to",
  "of",
  "in",
  "is",
  "it",
  "i",
  "my",
  "me",
  "do",
  "how",
  "why",
  "what",
  "when",
  "so",
  "if",
  "and",
  "or",
  "but",
  "this",
  "that",
  "for",
  "on",
  "with",
  "can",
  "does",
  "did",
  "get",
  "got",
  "am",
  "are",
  "was",
]);

function tokens(s: string): Set<string> {
  const out = new Set<string>();
  for (const m of s.toLowerCase().matchAll(WORD)) if (!STOP.has(m[0])) out.add(m[0]);
  return out;
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / Math.sqrt(a.size * b.size); // cosine-like on token sets
}

/**
 * Floor-tier ranking: score the learner text against each detour by its best-matching curated
 * question (lexical). Returns detours best-first with a [0,1]-ish score; empty text yields nothing.
 * No embedder — this is the floor/browser path and the lookup the pick UI is built from.
 */
export function suggestFloor(text: string, corpus: DetourCorpus[]): { detourId: string; score: number }[] {
  const q = tokens(text);
  if (!q.size) return [];
  return corpus
    .map((d) => ({
      detourId: d.detourId,
      score: Math.max(0, ...d.questions.map((c) => overlap(q, tokens(c)))),
    }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score);
}

/**
 * Capable-tier suggestion: route the learner text against the lock via the certified kernel router.
 * `embed` must produce the RAW/symmetric vector (the mode the pilot measured) for a single text;
 * `router` is the vendored `lockedRoute`. Returns null when routing is unavailable (no detours).
 */
export function suggestSemantic(
  text: string,
  lock: LessonLock,
  embed: (t: string) => Float32Array | number[],
  router: LockedRouter,
  humanFloor: number | null = null,
): Suggestion | null {
  const detours = lockDetours(lock);
  if (!detours.length) return null;
  // semEdges = [target, condition]; both are the detour id (the lock is keyed by detour id).
  const semEdges: [string, string][] = detours.map((d) => [d, d]);
  const d = router(text, semEdges, lock, embed);
  return {
    detourId: d.target,
    score: d.info.score,
    margin: d.info.margin,
    belowFloor: humanFloor != null && d.info.score < humanFloor,
    via: "locked",
  };
}
