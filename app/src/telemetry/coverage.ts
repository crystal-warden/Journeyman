/**
 * Coverage telemetry — local by default, shared only if the learner chooses to.
 *
 * Records how well the book covered each question asked, so a threshold for "this is outside what
 * this tutor covers" can be chosen from real data instead of guessed. A guessed threshold on a fuzzy
 * boundary is how you end up with a tutor that refuses "how do I read a file".
 *
 * THE PRIVACY MODEL IS THE POINT, so it is enforced by construction:
 *
 *   * **This module contains no network code whatsoever.** Not disabled, not behind a flag —
 *     absent. There is nothing here to accidentally switch on, and `no_network_calls` in the tests
 *     asserts it stays that way.
 *   * Everything is written to the record store (records/store.ts), which "Delete My Data" already
 *     clears, so the standing deletion obligation covers it with no extra plumbing.
 *   * Export is **user-initiated and reviewable**. `buildExport()` returns the exact object that
 *     would leave the device, so the learner can read it before deciding. Nothing is sent by this
 *     code at any point; submission is a separate, deliberate act.
 *   * Question text is stored locally (it is the learner's own data, on their own machine, and they
 *     cannot review what they cannot see) but is **excluded from the export unless explicitly
 *     requested**. The default export carries scores and counts only.
 *
 * What it is NOT: a safety mechanism, an idle timer, or a record of anything the learner did not
 * type. There is no background collection of any kind.
 */

import { readRecord, removeRecord, writeRecord } from "../records/store";
import { quantile } from "../utils/quantile";

export const STORAGE_KEY = "journeyman.coverage.v1";

/** Keep the log bounded — this is a tuning sample, not an archive. */
export const MAX_ENTRIES = 500;

export interface CoverageEntry {
  /** ms since epoch. Coarse ordering only; nothing depends on precision. */
  t: number;
  /** Score per meaningful query word — the comparable topicality figure. */
  perWord: number;
  /** Raw best-chapter score. */
  score: number;
  /** Meaningful words in the question. */
  words: number;
  /** Which chapter matched best, so coverage gaps can be attributed. */
  chapterId: string;
  /** Whether the learner had RAG grounding on. */
  grounded: boolean;
  /**
   * Cosine of the question against the best-matching passage, when semantic retrieval ran.
   *
   * `null` on any device without the embedder or the index, which is why it is recorded ALONGSIDE
   * `perWord` rather than replacing it: the floor tier will only ever produce the lexical figure, and
   * a threshold chosen from a sample that silently excludes those devices would not apply to them.
   * Comparing the two on the same questions is also the only way to learn whether the semantic tier
   * is worth its 133 MB.
   */
  semanticScore?: number | null;
  /** Why semantic retrieval did or did not run — so a gap in the data is legible, not mysterious. */
  semanticStatus?: string;
  /** The "Chapter > Section" path of the matched chunk (v2 indexes) — coverage gaps at the grain
   *  retrieval actually operates at. A chapter-level attribution hid a wrong-SECTION hit entirely. */
  section?: string | null;
  /** The question. Local only — never included in an export unless explicitly requested. */
  text: string;
}

export interface CoverageExport {
  version: 1;
  generatedAt: string;
  entryCount: number;
  /** Distribution summary — the part that is actually useful for choosing a threshold. */
  summary: {
    zeroMatchRate: number;
    perWord: { min: number; median: number; p90: number; max: number };
    /** The same distribution for the semantic signal, over the subset where it ran. */
    semantic: {
      n: number;
      min: number;
      median: number;
      p90: number;
      max: number;
    } | null;
  };
  entries: Omit<CoverageEntry, "text">[] | CoverageEntry[];
  includesQuestionText: boolean;
}

function read(): CoverageEntry[] {
  // A corrupt log reads as empty: it is not worth breaking the app over, and it is not load-bearing.
  const parsed = readRecord("coverage_telemetry");
  return Array.isArray(parsed) ? (parsed as CoverageEntry[]) : [];
}

function write(entries: CoverageEntry[]): void {
  try {
    writeRecord("coverage_telemetry", entries);
  } catch {
    // Telemetry is strictly optional; never throw.
  }
}

/** Record one question's coverage. Local only. */
export function recordCoverage(entry: Omit<CoverageEntry, "t">, now: number = Date.now()): void {
  const entries = read();
  entries.push({ ...entry, t: now });
  write(entries.slice(-MAX_ENTRIES));
}

export function readCoverage(): CoverageEntry[] {
  return read();
}

/** Clear the log. Also covered by "Delete My Data", which clears every record. */
export function clearCoverage(): void {
  removeRecord("coverage_telemetry");
}

/**
 * Build the object that would leave the device — and return it rather than sending it.
 *
 * `includeQuestionText` defaults to false: the summary and scores are what make a threshold
 * choosable, and they carry far less about the learner than their questions do.
 */
export function buildExport(includeQuestionText = false, now: Date = new Date()): CoverageExport {
  const entries = read();
  const perWordValues = entries.map((e) => e.perWord).sort((a, b) => a - b);
  const zeroMatches = entries.filter((e) => e.score === 0).length;

  // Only the questions where the semantic tier actually RAN. Treating an absent score as 0 would mix
  // "the book covers none of this" with "this device has no embedder" — the second is not a signal
  // about the question at all, and averaging it in would drag the distribution toward a threshold
  // that fits nothing. `n` is exported so a reader can see how much of the sample it represents.
  const semanticValues = entries
    .map((e) => e.semanticScore)
    .filter((v): v is number => typeof v === "number")
    .sort((a, b) => a - b);

  return {
    version: 1,
    generatedAt: now.toISOString(),
    entryCount: entries.length,
    summary: {
      zeroMatchRate: entries.length ? zeroMatches / entries.length : 0,
      perWord: {
        min: perWordValues.length ? perWordValues[0] : 0,
        median: quantile(perWordValues, 0.5),
        p90: quantile(perWordValues, 0.9),
        max: perWordValues.length ? perWordValues[perWordValues.length - 1] : 0,
      },
      semantic: semanticValues.length
        ? {
            n: semanticValues.length,
            min: semanticValues[0],
            median: quantile(semanticValues, 0.5),
            p90: quantile(semanticValues, 0.9),
            max: semanticValues[semanticValues.length - 1],
          }
        : null,
    },
    // An explicit ALLOW-list of exported fields, not "everything except text". If someone later
    // adds a field to CoverageEntry, it stays local until a human deliberately adds it here —
    // which is the right default for a path whose whole purpose is leaving the device.
    entries: includeQuestionText
      ? entries
      : entries.map((e) => ({
          t: e.t,
          perWord: e.perWord,
          score: e.score,
          words: e.words,
          chapterId: e.chapterId,
          grounded: e.grounded,
          // Both tiers travel together: comparing them on the same questions is the point.
          semanticScore: e.semanticScore,
          semanticStatus: e.semanticStatus,
        })),
    includesQuestionText: includeQuestionText,
  };
}
