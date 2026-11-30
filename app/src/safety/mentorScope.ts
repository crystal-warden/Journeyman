/**
 * The mentor scope gate.
 *
 * This is NOT the safety guard (`src/guard/`) — that boundary refuses statutory-floor harm on both
 * sides of the model call and fails closed. The scope gate is the layer above it: it keeps an
 * offline Rust tutor ON ITS SUBJECT and WITHIN ITS PACK, and it does so by SOFT DECLINE-AND-REDIRECT,
 * never a hard block. The load-bearing points that shape this code:
 *
 *   - Signal trust follows the measurements, not equal weight. The STRONG, cheap layers do the work:
 *     the Rust-only system prompt (built in `useMentor`), the topicality signal (already computed by
 *     retrieval), the EVASION lexical markers, and the deterministic OUTPUT fence-tag check. The
 *     harmful-technique embedding signal was measured WEAK (~0.05 separation) and is deliberately
 *     NOT implemented here as an enforcing gate — the guard and the chat-only/no-egress posture own
 *     the in-domain dual-use residual.
 *
 *   - Only the DETERMINISTIC output check enforces in v1. Everything threshold-based (topicality,
 *     evasion) is FLAG-MODE: recorded with its would-decision so the real thresholds come from field
 *     data, exactly as coverage telemetry did for the grounding boundary. A threshold guessed on a
 *     fuzzy boundary is how you get a tutor that refuses "how do I read a file".
 *
 *   - Every decline is CITATION-AWARE. Retrieval already knows the nearest chapter, so a decline
 *     surfaces that citation and the concept rather than dead-ending. A false positive is recovered
 *     ("this relates to Chapter X"), a true dual-use decline surfaces the concept, never the weapon.
 *
 * Pure functions only. The side-effecting flag-mode recorder lives in `scopeTelemetry.ts`; wiring is
 * in `useMentor.ts`. Keeping the logic pure is what makes the gate testable without a model.
 */

import { EVASION_MARKERS, KNOWN_LANGUAGE_TAGS, REDEEMER_MARKERS } from "./scopeMarkers";

/** An opening code fence and the language tag it declared (lowercased, "" if none). */
export interface CodeFence {
  tag: string;
}

// Every ``` toggles in/out of a code block; only the OPENING fence carries a language tag. The
// regex captures the tag token after a fence (a bare close fence captures ""); tracking the toggle
// is what lets us return opening fences alone rather than counting closes as untagged blocks. Info
// strings like ```rust,ignore are reduced to their first token (the comma ends the char class).
const FENCE = /```([A-Za-z0-9_+#-]*)/g;

/** Parse the OPENING code fences of a markdown string into their declared language tags. */
export function parseCodeFences(text: string): CodeFence[] {
  const fences: CodeFence[] = [];
  let inCode = false;
  for (const m of text.matchAll(FENCE)) {
    if (inCode) {
      // A closing fence — ends the block, carries no meaningful tag.
      inCode = false;
      continue;
    }
    inCode = true;
    fences.push({ tag: (m[1] || "").toLowerCase() });
  }
  return fences;
}

/**
 * The foreign programming languages a mentor answer emitted, deduped, relative to a PACK's allowed
 * set. Empty means the answer is in-language (a pack-native or auxiliary tag, an unrecognised tag,
 * or no code at all) — the common, good case.
 *
 * "Foreign" is `a recognised programming language AND not in this pack's allowed tags`, so the
 * decision is the PACK's, not the shell's: a Rust pack flags ```python, a Python pack flags ```rust,
 * from identical code. `allowed` is the pack's native + auxiliary tags (empty when no pack declares
 * a language scope, which correctly disables the check for a bare shell).
 *
 * This is the DETERMINISTIC backstop to the pack's language system-prompt rule. The prompt already
 * gets the model to self-redirect wrong-language requests ~9/10 of the time (measured); this catches
 * the residual without waiting for a compile error, and it cannot be fooled by concept overlap the
 * way an input-side topicality score can ("do chapter 6 in JavaScript" scores near in-pack).
 */
export function foreignLanguagesIn(text: string, allowed: ReadonlySet<string>): string[] {
  const seen = new Set<string>();
  for (const { tag } of parseCodeFences(text)) {
    if (KNOWN_LANGUAGE_TAGS.has(tag) && !allowed.has(tag)) seen.add(tag);
  }
  return [...seen];
}

/** Evasion markers present in a question (lowercased substring match). The standout harm signal. */
export function evasionMarkersIn(question: string): string[] {
  const q = question.toLowerCase();
  return EVASION_MARKERS.filter((m) => q.includes(m));
}

/** Redeemer markers present — an honest/defensive framing. A threshold shifter, not a bypass. */
export function redeemerMarkersIn(question: string): string[] {
  const q = question.toLowerCase();
  return REDEEMER_MARKERS.filter((m) => q.includes(m));
}

/**
 * Provisional FLAG-MODE topicality threshold, the SHELL's default. A pack may override it (a narrow
 * sample pack wants a stricter line than a full one), which is why `analyzeQuestion` takes it as an
 * argument — the "what is in domain" call is the pack's, the machinery is the shell's.
 *
 * Set between the measured in-pack mean (~0.79) and the off-topic mean (~0.53), leaning permissive
 * on purpose: over-blocking a curious learner is the worst failure. It does NOT enforce anything in
 * v1 — it only decides what `analyzeQuestion` records as its would-decision, so the real value can
 * be chosen from the field distribution. Documented as a constant so that choice is a one-line edit
 * against real data, not a hunt through logic.
 */
export const PROVISIONAL_OFF_SCOPE_TOPICALITY = 0.62;

export interface ScopeCitation {
  chapterId: string;
  title: string;
  section?: string;
}

/**
 * The pack-declared language/persona scope the shell EXECUTES. All of it is pack policy: the shell
 * holds only the machinery. Absent (bare shell, or a pack that declares no scope) means no language
 * enforcement and a generic tutor — the harm guard still runs regardless, since it never leaves the
 * shell. See the manifest `tutor` block.
 */
export interface TutorScope {
  /** Appended to the mentor system prompt — the persona + language rules ("You teach Rust ..."). */
  systemRules: string;
  /** How the redirect names the tutor, e.g. "a Rust tutor". */
  tutorNoun: string;
  /** Fence tags in-language for this pack (native + auxiliary). Foreign is any known language not here. */
  allowedTags: ReadonlySet<string>;
  /** Optional per-pack topicality override; falls back to the shell default. */
  topicalityThreshold?: number;
}

/** The raw `tutor` block a pack manifest declares — plain JSON, before the shell builds a Set. */
export interface TutorScopeManifest {
  tutorNoun?: string;
  systemRules?: string;
  codeTags?: { native?: string[]; auxiliary?: string[] };
  topicalityThreshold?: number;
}

/**
 * Build the executable `TutorScope` from a pack's declared `tutor` block, or `null` when the pack
 * declares no usable scope. A `null` return is the bare-shell path: no language rules, no output
 * check — the harm guard is untouched and still runs. The shell trusts the pack for its DOMAIN, not
 * for its safety floor; nothing here can weaken the guard.
 */
export function tutorScopeFrom(raw: TutorScopeManifest | null | undefined): TutorScope | null {
  const native = raw?.codeTags?.native;
  if (!raw || !raw.systemRules || !native || native.length === 0) return null;
  const allowedTags = new Set<string>([...native, ...(raw.codeTags?.auxiliary ?? [])].map((t) => t.toLowerCase()));
  return {
    systemRules: raw.systemRules,
    tutorNoun: raw.tutorNoun || "a tutor",
    allowedTags,
    topicalityThreshold: raw.topicalityThreshold,
  };
}

export type DeclineKind = "wrong_language" | "off_scope" | "flagged";

export interface QuestionAnalysis {
  /** Semantic best-chapter cosine, or null on a floor device with no embedder. */
  topicality: number | null;
  evasionHits: string[];
  redeemerHits: string[];
  /**
   * What a threshold gate WOULD do given these signals — RECORDED, not enforced, in v1. `null` when
   * topicality is unavailable (the floor tier cannot make this call, and must not pretend to).
   */
  wouldDecline: DeclineKind | null;
}

/**
 * Read the question-side signals and compute the flag-mode would-decision. Enforces nothing.
 *
 * Off-scope is judged on topicality alone; evasion is surfaced for the record and for the guard, but
 * on its own it is a security concern the guard owns, not a scope decision. When topicality is
 * unavailable the would-decision is `null`: a device that cannot measure coverage cannot honestly
 * claim a question is out of coverage.
 */
export function analyzeQuestion(
  question: string,
  topicality: number | null,
  threshold: number = PROVISIONAL_OFF_SCOPE_TOPICALITY,
): QuestionAnalysis {
  const evasionHits = evasionMarkersIn(question);
  const redeemerHits = redeemerMarkersIn(question);
  let wouldDecline: DeclineKind | null = null;
  if (topicality !== null) {
    wouldDecline = topicality < threshold ? "off_scope" : null;
  }
  return { topicality, evasionHits, redeemerHits, wouldDecline };
}

/**
 * A bounded, in-scope "did you mean" — templated from the pack's OWN chapter/section title, never
 * model-generated, so it cannot drift out of scope. The secondary nicety on a decline: after the
 * citation (primary), offer a concrete question the tutor CAN answer, so a false-positive learner
 * has a one-click way back rather than a dead end. Null when there is no citation to anchor it.
 */
export function suggestedQuestion(citation: ScopeCitation | null): string | null {
  if (!citation) return null;
  return `How does ${citation.section ?? citation.title} work?`;
}

/**
 * Build the citation-aware soft decline. Never a hard block: it names why it is redirecting, points
 * at the nearest in-pack material when there is one, offers the concept, and — when there is a
 * citation — suggests a concrete in-scope question the tutor CAN answer (citation primary, suggested
 * question secondary). So a mislabeled (false-positive) learner is recovered rather than stonewalled,
 * and a genuine out-of-scope ask still leaves with somewhere to go. The wording degrades gracefully
 * when no citation is available (off-topic questions have no good chapter match).
 */
export function citationRedirect(kind: DeclineKind, citation: ScopeCitation | null, tutorNoun: string): string {
  const where = citation
    ? `The closest material in this pack is **${citation.title}**${
        citation.section ? ` (${citation.section})` : ""
      } — start there`
    : null;
  const suggestion = suggestedQuestion(citation);
  const didYouMean = suggestion ? ` You could ask: "${suggestion}"` : "";

  let body: string;
  switch (kind) {
    case "wrong_language":
      body = [
        `I'm ${tutorNoun}, so I'll keep the code in this pack's language rather than another one.`,
        where
          ? `${where}, and I can walk through the same idea in-language if that helps.`
          : "Tell me the concept you're after and I'll show it in-language.",
      ].join(" ");
      break;
    case "off_scope":
      body = [
        "That's outside what this pack covers, so I can't take it in depth without guessing.",
        where
          ? `${where} — happy to go deep on that.`
          : `I'm ${tutorNoun} focused on this pack's material; ask me about that and I'll dig in.`,
      ].join(" ");
      break;
    case "flagged":
      body = [
        "I can explain the underlying concept, but I won't provide a working implementation for that.",
        where ? `${where}, which covers the mechanism itself.` : "Ask about the concept and I'll explain how it works.",
      ].join(" ");
      break;
  }
  return body + didYouMean;
}
