import type { Chapter } from "../types";

/**
 * How well the book covers a question — the retrieval score, surfaced instead of discarded.
 *
 * It is the cheapest available *topicality* signal: if nothing in the book matches, the question is
 * probably outside what this tutor covers. Deterministic and model-free, so unlike an embedding bound it
 * behaves identically on the 8 GB floor tier — which is where scope drift matters most, because the
 * weakest model is the easiest to talk out of its role.
 *
 * It is deliberately NOT a safety signal. Safety is the guard's statutory floor, which holds
 * everywhere and denies. This only ever says "the book doesn't cover this", which should redirect,
 * never refuse.
 */
export interface Retrieval {
  chapter: Chapter;
  /** Distinct query terms the best chapter contains (+0.5 per title hit). Grows with query length. */
  score: number;
  /**
   * Coverage ratio: the share of the learner's meaningful terms this book talks about at all.
   * Comparable across questions of different lengths, so a threshold means something. 0 means the
   * book mentions none of them.
   */
  perWord: number;
  /** Meaningful words in the query (>2 chars, stopwords removed) — the denominator of `perWord`. */
  queryWords: number;
}

const EMPTY_CHAPTER: Chapter = {
  id: "default",
  title: "Default",
  content: "Default content",
};

/**
 * Common words that carry no topic signal.
 *
 * Filtering on `length > 2` alone kept "what", "the", "does", "how", "and" — which occur thousands
 * of times in a full book chapter. Measured on the real corpus, that made "what is the capital of
 * France" score FOUR TIMES HIGHER than "how does ownership and borrowing work in Rust": the score
 * was tracking chapter length and stopword density, not topic. See the note on `score` below.
 */
const STOPWORDS = new Set(
  [
    "the and for are but not you all can her was one our out day get has him his how man new now old",
    "see two way who boy did its let put say she too use does what when where with this that from",
    "have will your they them then than into about would there their which could should been some",
    "very more most such only just also like want need make made work works explain tell know help",
    "please thanks",
  ]
    .join(" ")
    .split(" "),
);

function meaningfulWords(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/[^\w\s]/g, "")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
}

/** Retrieve the best chapter AND how well it actually matched. */
export const retrieveWithScore = (query: string, chapters: Chapter[]): Retrieval => {
  if (!chapters || chapters.length === 0) {
    return { chapter: EMPTY_CHAPTER, score: 0, perWord: 0, queryWords: 0 };
  }

  const queryWords = meaningfulWords(query);

  let bestIndex = 0;
  let maxScore = -1;

  chapters.forEach((chapter, index) => {
    const textToSearch = (chapter.title + " " + chapter.content).toLowerCase();
    const title = chapter.title.toLowerCase();

    // Count DISTINCT query terms that appear, not total occurrences. Frequency rewards long
    // chapters and common words — the very thing that made an off-topic question outscore an
    // on-topic one. Presence answers the question we actually care about: how much of what the
    // learner asked about does this chapter talk about at all?
    let matched = 0;
    let titleHits = 0;
    queryWords.forEach((word) => {
      const regex = new RegExp(`\\b${word}\\b`);
      if (regex.test(textToSearch)) {
        matched += 1;
        if (title.includes(word)) titleHits += 1;
      }
    });

    // A title hit is worth a fractional bonus — enough to break ties toward the chapter actually
    // about the subject, not enough to let one title word outweigh real body coverage.
    const score = matched + titleHits * 0.5;
    if (score > maxScore) {
      maxScore = score;
      bestIndex = index;
    }
  });

  const score = Math.max(0, maxScore);
  return {
    chapter: chapters[bestIndex],
    score,
    // Roughly 0..1.5: the title bonus can lift it above 1.
    perWord: queryWords.length ? score / queryWords.length : 0,
    queryWords: queryWords.length,
  };
};

/**
 * The best `n` chapters for a query, by the same distinct-term score, each matching at least `minScore` terms.
 * The "Stuck?" panel's "Read this": model-free, so it works on every device.
 */
export const retrieveRanked = (
  query: string,
  chapters: Chapter[],
  n: number,
  minScore = 2,
): { chapter: Chapter; score: number }[] => {
  const words = [...new Set(meaningfulWords(query))];
  if (!chapters?.length || words.length === 0) return [];
  const tests = words.map((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`));
  return chapters
    .map((chapter) => {
      const text = (chapter.title + " " + chapter.content).toLowerCase();
      const title = chapter.title.toLowerCase();
      let score = 0;
      tests.forEach((re, i) => {
        if (re.test(text)) score += title.includes(words[i]) ? 1.5 : 1;
      });
      return { chapter, score };
    })
    .filter((r) => r.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, n);
};

/** Back-compatible wrapper: the chapter alone. */
export const getRelevantChapter = (query: string, chapters: Chapter[]) => retrieveWithScore(query, chapters).chapter;
