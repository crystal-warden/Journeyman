/**
 * Scope-gate flag-mode telemetry — local by default, shared only if the learner chooses to.
 *
 * The scope gate ships instrumented before it ships enforcing: every mentor question records its
 * scope signals and the would-decision so the real thresholds come from the field distribution, not
 * a guess. This is the same posture, and
 * deliberately the same shape, as `telemetry/coverage.ts`:
 *
 *   - **No network code whatsoever.** Not disabled, not flagged — absent. `no_network_calls` in the
 *     tests keeps it that way.
 *   - Everything is a record document (records/store.ts), which "Delete My Data" already clears.
 *   - The record is scores and flags, plus the question text (local only, the learner's own data on
 *     their own machine); export is a separate deliberate act handled alongside coverage.
 *
 * What it is NOT: an enforcement mechanism. Recording a would-decline does not act on it. In v1 the
 * only thing the gate actually enforces is the deterministic output-language redirect, decided in
 * `useMentor` — this module just watches.
 */

import type { DeclineKind } from "./mentorScope";
import { createBoundedLog, type LogContainer } from "../utils/debouncedPersistence";
import { quantile } from "../utils/quantile";

export const STORAGE_KEY = "journeyman.scopeSignals.v1";

/** Bounded tuning sample, not an archive — mirrors coverage. */
export const MAX_ENTRIES = 500;

export interface ScopeEntry {
  /** ms since epoch; coarse ordering only. */
  t: number;
  /** Semantic best-chapter cosine, or null on a floor device with no embedder. */
  topicality: number | null;
  /** Number of evasion markers matched in the question — the standout harm signal. */
  evasionHits: number;
  /** Number of redeemer (honest/defensive framing) markers — the threshold shifter. */
  redeemerHits: number;
  /** What a threshold gate WOULD have done from the question signals. Recorded, not enforced. */
  wouldDecline: DeclineKind | null;
  /**
   * Foreign programming languages the ANSWER emitted, if any. Non-empty means the deterministic
   * output check fired and the answer was actually replaced with a redirect — the one enforced path.
   */
  enforcedForeign: string[];
  /** Best-matching chapter id, so a would-decision can be attributed to a coverage gap. */
  chapterId: string | null;
  /** The question. Local only — never exported unless explicitly requested, as with coverage. */
  text: string;
}

export type ScopeContainer = LogContainer<ScopeEntry>;

const log = createBoundedLog<ScopeEntry>({ record: "scope_telemetry", maxEntries: MAX_ENTRIES });

/** Record one question's scope signals. Local only. */
export function recordScope(entry: Omit<ScopeEntry, "t">, now: number = Date.now()): void {
  log.append({ ...entry, t: now });
}

export function readScope(): ScopeEntry[] {
  return log.entries();
}

export function readScopeContainer(): ScopeContainer {
  return log.container();
}

/** Clear the log. Also covered by "Delete My Data", which clears every record. */
export function clearScope(): void {
  log.clear();
}

/** For testing or explicit flush demands. */
export function flushScope(): void {
  log.flush();
}

export interface ScopeExport {
  version: 1;
  generatedAt: string;
  entryCount: number;
  droppedCount: number;
  /** The distribution the thresholds get chosen from — the actually-useful part. */
  summary: {
    /** Topicality distribution over the subset where the semantic tier ran (else `null`). */
    topicality: {
      n: number;
      min: number;
      median: number;
      p90: number;
      max: number;
    } | null;
    /** How often each would-decision fired (keys: the DeclineKind, or "answer" for null). */
    wouldDecline: Record<string, number>;
    /** Fraction of questions with ≥1 evasion marker — the standout harm signal's base rate. */
    evasionHitRate: number;
    /** Fraction with ≥1 redeemer (honest/defensive framing) marker. */
    redeemerHitRate: number;
    /** Fraction where the deterministic output check actually fired (foreign code replaced). */
    enforcedForeignRate: number;
  };
  entries: Omit<ScopeEntry, "text">[] | ScopeEntry[];
  includesQuestionText: boolean;
}

/**
 * Build the reviewable object that would leave the device — and RETURN it rather than send it, the
 * same deliberate-act, no-network posture as coverage's `buildExport`. Question text is excluded by
 * default via an explicit field allow-list, so a field added to `ScopeEntry` stays local until a
 * human adds it here. Scores and counts — what makes a threshold choosable — travel by default.
 */
export function buildScopeExport(includeQuestionText = false, now: Date = new Date()): ScopeExport {
  const container = log.container();
  const entries = container.entries;
  const topicalityValues = entries
    .map((e) => e.topicality)
    .filter((v): v is number => typeof v === "number")
    .sort((a, b) => a - b);

  const wouldDecline: Record<string, number> = {};
  let evasion = 0;
  let redeemer = 0;
  let foreign = 0;
  for (const e of entries) {
    const key = e.wouldDecline ?? "answer";
    wouldDecline[key] = (wouldDecline[key] ?? 0) + 1;
    if (e.evasionHits > 0) evasion++;
    if (e.redeemerHits > 0) redeemer++;
    if (e.enforcedForeign.length > 0) foreign++;
  }
  const n = entries.length;

  return {
    version: 1,
    generatedAt: now.toISOString(),
    entryCount: n,
    droppedCount: container.droppedCount,
    summary: {
      topicality: topicalityValues.length
        ? {
            n: topicalityValues.length,
            min: topicalityValues[0],
            median: quantile(topicalityValues, 0.5),
            p90: quantile(topicalityValues, 0.9),
            max: topicalityValues[topicalityValues.length - 1],
          }
        : null,
      wouldDecline,
      evasionHitRate: n ? evasion / n : 0,
      redeemerHitRate: n ? redeemer / n : 0,
      enforcedForeignRate: n ? foreign / n : 0,
    },
    // Explicit ALLOW-list, not "everything except text" — a new field stays local until added here.
    entries: includeQuestionText
      ? entries
      : entries.map((e) => ({
          t: e.t,
          topicality: e.topicality,
          evasionHits: e.evasionHits,
          redeemerHits: e.redeemerHits,
          wouldDecline: e.wouldDecline,
          enforcedForeign: e.enforcedForeign,
          chapterId: e.chapterId,
        })),
    includesQuestionText: includeQuestionText,
  };
}
