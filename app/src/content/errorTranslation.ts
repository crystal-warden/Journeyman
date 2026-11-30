/**
 * Compiler-error translation — the shell MECHANISM half of the error-translator seam.
 *
 * When a toolchain command fails, the shell already has its stderr. This turns a raw diagnostic into
 * a plain-language explanation + a book citation — but the shell knows nothing about rustc or E0382.
 * The pack ships an ERROR MAP (code → explanation/fix/chapter); the shell scans the stderr for those
 * codes and surfaces the matches. No toolchain-specific parser lives here: the pack's own codes are
 * the search keys, so a Python pack could map `IndentationError`, a networking pack a errno. Instant,
 * offline, curated, and cited — the deterministic path; "ask the mentor" (the LLM) is the fallback.
 *
 * The pack is untrusted data: `parseErrorMap` validates and drops malformed entries.
 */

export interface ErrorExplanation {
  /** The diagnostic code, e.g. "E0382" — also the default substring matched in the toolchain stderr. */
  code: string;
  /** A short human title, e.g. "Value used after move". */
  title: string;
  /** Plain-language: what actually happened, in the learner's terms. */
  plain: string;
  /** How to fix it — the concrete next step. */
  fix: string;
  /** The chapter that teaches this, for a "read more" jump (a corpus chapter id). */
  chapterId?: string;
  /** An extra substring to match beyond `code` (e.g. a message fragment for codeless diagnostics). */
  match?: string;
}

export type ErrorMap = Record<string, ErrorExplanation>;

export interface ErrorTranslation extends ErrorExplanation {
  /** Where in the stderr this matched — used to order translations by appearance. */
  at: number;
}

function validExplanation(code: string, v: unknown): v is ErrorExplanation {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  if (typeof o.title !== "string" || !o.title) return false;
  if (typeof o.plain !== "string" || !o.plain) return false;
  if (typeof o.fix !== "string" || !o.fix) return false;
  if (o.chapterId !== undefined && typeof o.chapterId !== "string") return false;
  if (o.match !== undefined && typeof o.match !== "string") return false;
  return typeof code === "string" && code.length > 0;
}

/** Validate a pack's error map, dropping any malformed entry. Never throws. */
export function parseErrorMap(raw: unknown): ErrorMap {
  if (!raw || typeof raw !== "object") return {};
  const out: ErrorMap = {};
  for (const [code, v] of Object.entries(raw as Record<string, unknown>)) {
    if (validExplanation(code, v)) {
      out[code] = { ...(v as ErrorExplanation), code };
    }
  }
  return out;
}

/**
 * Find the pack's known errors present in a toolchain's stderr, ordered by first appearance and
 * deduped. `limit` caps how many are surfaced so a cascade of errors does not bury the learner.
 */
export function translateErrors(stderr: string, map: ErrorMap, limit = 2): ErrorTranslation[] {
  if (!stderr) return [];
  const hits: ErrorTranslation[] = [];
  for (const exp of Object.values(map)) {
    const needle = exp.code;
    let at = stderr.indexOf(needle);
    if (at < 0 && exp.match) at = stderr.indexOf(exp.match);
    if (at >= 0) hits.push({ ...exp, at });
  }
  hits.sort((a, b) => a.at - b.at);
  return hits.slice(0, limit);
}
