/**
 * Concept Map (Lesson menu): every concept in the pack's ledger, where it is taught, what it builds on, where it is
 * used next, and how far the learner has come with it.
 *
 * The ledger is the pack's `concepts.json`: each concept names the lesson that teaches it. A
 * concept counts as learned once the learner has finished that lesson or its quiz set, and as read once the reader
 * recorded active reading time on it (see useChapterTracker); otherwise it is not yet reached. The map claims nothing
 * more than that: it is where each idea is taught and whether the learner was there, not a test of mastery.
 *
 * The ledger's optional fields (`kind`, `requires`, `used_in`) arrived with the 2026-10-31 design; an older ledger has
 * none, and the map shows what exists. The model here is shared by the list view and by the graph view that comes
 * later: `buildsOn` is the edge list, kept by concept id, so a graph draws from the same rows.
 */

import type { Chapter } from "../../types";
import type { PackPart } from "../../content/sample";
import { buildChapterNav, type NavGroup } from "../reader/chapterNav";

/** What sort of thing a concept is. A skill or a tool has no code pattern; the ledger's checker skips it. */
export type ConceptKind = "language" | "library" | "skill" | "tool";
const KINDS: readonly ConceptKind[] = ["language", "library", "skill", "tool"];

/** One entry of the pack's concept ledger, as the view needs it. */
export interface Concept {
  id: string;
  name: string;
  /** The chapter id of the lesson that teaches it. */
  section: string;
  /** Absent in older ledgers. */
  kind?: ConceptKind;
  /** Ids of the concepts it builds on. Absent or empty in older ledgers. */
  requires?: string[];
  /** Chapter ids of the lessons that use it after it is taught. Absent or empty in older ledgers. */
  usedIn?: string[];
}

function stringList(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x): x is string => typeof x === "string");
  return out.length > 0 ? out : undefined;
}

/**
 * Read the ledger file. A pack without one, or with one this shell cannot read, has no ledger (null), and the menu
 * item is disabled. An entry without an id, a name and a section is malformed and dropped rather than shown
 * half-formed. The optional fields are kept when they have the declared shape: `kind` must be one of the four kinds,
 * `requires` and `used_in` are lists of strings (an item of another type is skipped). A field of the wrong shape is
 * treated as absent, which is what an older ledger has.
 */
export function parseConceptLedger(data: unknown): Concept[] | null {
  const list = (data as { concepts?: unknown } | null)?.concepts;
  if (!Array.isArray(list)) return null;
  const out: Concept[] = [];
  for (const c of list) {
    const e = c as Record<string, unknown> | null;
    if (!e || typeof e.id !== "string" || typeof e.name !== "string" || typeof e.section !== "string") continue;
    const concept: Concept = { id: e.id, name: e.name, section: e.section };
    if (KINDS.includes(e.kind as ConceptKind)) concept.kind = e.kind as ConceptKind;
    const requires = stringList(e.requires);
    if (requires) concept.requires = requires;
    const usedIn = stringList(e.used_in);
    if (usedIn) concept.usedIn = usedIn;
    out.push(concept);
  }
  return out.length > 0 ? out : null;
}

/** How far the learner has come with a concept, in the words the dialog shows. */
export type ConceptStatus = "learned" | "read" | "not yet";

/** A lesson the dialog can open: its index in the pack's chapter list and the label the book gives it. */
export interface LessonLink {
  id: string;
  /** Index into the pack's chapter list, which is what opening it in the reader takes. */
  index: number;
  /** "3.2 Data Types": the lesson as the book numbers it. */
  text: string;
}

export interface ConceptRow {
  id: string;
  name: string;
  kind: ConceptKind | null;
  taughtIn: LessonLink;
  /** The concepts it builds on, in the ledger's order, only those shown in this map. */
  buildsOn: { id: string; name: string }[];
  /** The lessons that use it after it is taught, in book order, without the lesson that teaches it. */
  usedNext: LessonLink[];
  status: ConceptStatus;
}

export interface ConceptGroup {
  key: string;
  /** The act's title from the pack's parts, the chapter's heading for a pack without parts, or null for unnumbered pages. */
  heading: string | null;
  concepts: ConceptRow[];
}

export interface LearnerProgress {
  /** Chapter ids whose lesson or quiz set the learner finished. */
  completed: ReadonlySet<string>;
  /** Seconds of active reading recorded on a chapter id. */
  readSeconds: (chapterId: string) => number;
}

export function conceptStatus(sectionId: string, progress: LearnerProgress): ConceptStatus {
  if (progress.completed.has(sectionId)) return "learned";
  if (progress.readSeconds(sectionId) > 0) return "read";
  return "not yet";
}

/**
 * Every concept of the ledger, grouped by act (the pack's parts) in book order, each concept in the ledger's order
 * within its lesson. A pack without parts is grouped the way its table of contents reads (buildChapterNav). A concept
 * whose lesson is not in this pack is left out: there would be nothing to open. A "builds on" id that names no shown
 * concept, and a "used in" id that names no page of the pack, are left out for the same reason.
 */
export function conceptMap(
  concepts: readonly Concept[],
  chapters: readonly Chapter[],
  parts: readonly PackPart[] | undefined,
  progress: LearnerProgress,
): ConceptGroup[] {
  const nav: NavGroup[] = buildChapterNav(chapters, parts);
  const links = new Map<string, LessonLink>();
  const groupOf = new Map<string, { key: string; heading: string | null }>();
  for (const g of nav) {
    for (const item of g.items) {
      links.set(item.id, { id: item.id, index: item.index, text: item.label.text });
      groupOf.set(item.id, { key: g.key, heading: g.heading });
    }
  }

  const shown = concepts.filter((c) => links.has(c.section));
  const nameOf = new Map(shown.map((c) => [c.id, c.name]));

  const rows: ConceptRow[] = shown.map((c) => {
    const taughtIn = links.get(c.section)!;
    const buildsOn = (c.requires ?? [])
      .filter((id) => id !== c.id && nameOf.has(id))
      .map((id) => ({ id, name: nameOf.get(id)! }));
    const usedNext = [...new Set(c.usedIn ?? [])]
      .filter((id) => id !== c.section && links.has(id))
      .map((id) => links.get(id)!)
      .sort((a, b) => a.index - b.index);
    return {
      id: c.id,
      name: c.name,
      kind: c.kind ?? null,
      taughtIn,
      buildsOn,
      usedNext,
      status: conceptStatus(c.section, progress),
    };
  });
  // Stable sort: the ledger's order holds within a lesson.
  rows.sort((a, b) => a.taughtIn.index - b.taughtIn.index);

  const groups: ConceptGroup[] = [];
  for (const row of rows) {
    const g = groupOf.get(row.taughtIn.id) ?? { key: "other", heading: null };
    const last = groups[groups.length - 1];
    if (last && last.key === g.key) last.concepts.push(row);
    else groups.push({ ...g, concepts: [row] });
  }
  return groups;
}

/** "All" shows every concept; "known" only those learned or read, which is what the old list showed. */
export type ConceptFilter = "all" | "known";

/** The groups with only the rows that pass the filter and the search; a group with no row left is dropped. */
export function filterConceptMap(
  groups: readonly ConceptGroup[],
  filter: ConceptFilter,
  query: string,
): ConceptGroup[] {
  const q = query.trim().toLowerCase();
  const out: ConceptGroup[] = [];
  for (const g of groups) {
    const concepts = g.concepts.filter(
      (c) => (filter === "all" || c.status !== "not yet") && (q === "" || c.name.toLowerCase().includes(q)),
    );
    if (concepts.length > 0) out.push({ ...g, concepts });
  }
  return out;
}

export interface ConceptCounts {
  total: number;
  learned: number;
  read: number;
}

export function countConcepts(groups: readonly ConceptGroup[]): ConceptCounts {
  const counts: ConceptCounts = { total: 0, learned: 0, read: 0 };
  for (const g of groups) {
    for (const c of g.concepts) {
      counts.total += 1;
      if (c.status === "learned") counts.learned += 1;
      else if (c.status === "read") counts.read += 1;
    }
  }
  return counts;
}

/**
 * The line the dialog shows and announces: the learner's count, then what the list is showing now, so the text
 * changes whenever the filter or the search does and a screen reader hears the change.
 */
export function conceptSummary(all: ConceptCounts, shown: number, filter: ConceptFilter, query: string): string {
  const head = `${all.learned} of ${all.total} learned${all.read > 0 ? `, ${all.read} read` : ""}.`;
  const q = query.trim();
  const noun = shown === 1 ? "concept" : "concepts";
  if (q !== "") {
    const where = filter === "known" ? " you know" : "";
    return shown === 0
      ? `${head} No concept${where} matches "${q}".`
      : `${head} Showing ${shown} ${noun}${where} matching "${q}".`;
  }
  if (filter === "known") {
    return shown === 0
      ? `${head} Nothing to show yet: finish or read a lesson first.`
      : `${head} Showing the ${shown} you know.`;
  }
  return `${head} Showing all ${shown}.`;
}
