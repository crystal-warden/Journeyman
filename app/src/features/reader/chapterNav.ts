import type { Chapter } from "../../types";
import { partsByChapter, type PackPart } from "../../content/sample";

/**
 * The book's own numbering, read from chapter ids. The chapter list is flat (111 entries for the Rust
 * book) and a page's position in it means nothing to a learner; "3.2 Data Types" is what the printed
 * book says. Only the id shapes below are recognised. Any other id keeps its bare title: a pack must
 * never be shown numbers it did not declare.
 *
 *   ch03-02-data-types      section 3.2          ch03-00-...  opening page of chapter 3
 *   appendix-01-keywords    Appendix A           appendix-00  the appendices' own page
 *   title-page, foreword, ch00-xx-...            front matter, titles alone
 */
export type NavKind = "front" | "chapter" | "section" | "appendix" | "plain";

export interface ChapterLabel {
  kind: NavKind;
  /** "3.2", "3", "A", or null when the id declares no number. */
  number: string | null;
  title: string;
  /** What the learner reads: "3.2 Data Types", "Appendix A Keywords", or the title alone. */
  text: string;
  /** Chapter number for chapter and section pages, else null. */
  chapterNo: number | null;
}

const SECTION_ID = /^ch(\d{2,3})-(\d{2})(?:-|$)/;
const APPENDIX_ID = /^appendix-(\d{2})(?:-|$)/;
const FRONT_IDS = new Set(["title-page", "foreword"]);

/** The book titles its appendices "Appendix A: Keywords"; the label supplies that prefix itself. */
function stripAppendixPrefix(title: string): string {
  return title.replace(/^Appendix\s+[A-Z]\s*(?:[:–—-]\s*)?/i, "").trim() || title;
}

export function chapterLabel(id: string, title: string): ChapterLabel {
  const plain: ChapterLabel = { kind: "plain", number: null, title, text: title, chapterNo: null };
  if (FRONT_IDS.has(id)) return { ...plain, kind: "front" };

  const app = APPENDIX_ID.exec(id);
  if (app) {
    const n = Number(app[1]);
    // 00 is the appendices' own page and has no letter; past Z there is nothing sensible to print.
    if (n < 1 || n > 26) return { ...plain, kind: "appendix" };
    const letter = String.fromCharCode(64 + n);
    const bare = stripAppendixPrefix(title);
    return { kind: "appendix", number: letter, title: bare, text: `Appendix ${letter} ${bare}`, chapterNo: null };
  }
  if (id === "appendix-00") return { ...plain, kind: "appendix" };

  const sec = SECTION_ID.exec(id);
  if (sec) {
    const chapterNo = Number(sec[1]);
    const section = Number(sec[2]);
    if (chapterNo === 0) return { ...plain, kind: "front" };
    if (section === 0) {
      return { kind: "chapter", number: String(chapterNo), title, text: `${chapterNo} ${title}`, chapterNo };
    }
    const number = `${chapterNo}.${section}`;
    return { kind: "section", number, title, text: `${number} ${title}`, chapterNo };
  }
  return plain;
}

export interface NavItem {
  /** Index into the pack's chapter list: what the reader's state holds. */
  index: number;
  id: string;
  label: ChapterLabel;
}

export interface NavGroup {
  key: string;
  /** Null for a run of unnumbered pages, which render without a heading. */
  heading: string | null;
  items: NavItem[];
}

/**
 * Group the flat chapter list the way a table of contents reads: front matter, each chapter with its
 * sections beneath, then the appendices. Order within the pack is kept; a group opens where its first
 * page appears. A pack whose ids carry no numbering comes back as one heading-less group.
 */
export function buildChapterNav(
  chapters: readonly Pick<Chapter, "id" | "title">[],
  parts?: readonly PackPart[],
): NavGroup[] {
  // A pack that declares its parts (acts) is grouped by them, in its own words; its ids need no numbering.
  if (parts?.length) return groupByParts(chapters, parts);
  const groups: NavGroup[] = [];
  const byKey = new Map<string, NavGroup>();
  const open = (key: string, heading: string | null): NavGroup => {
    let g = byKey.get(key);
    if (!g) {
      g = { key, heading, items: [] };
      byKey.set(key, g);
      groups.push(g);
    }
    return g;
  };

  chapters.forEach((ch, index) => {
    const label = chapterLabel(ch.id, ch.title);
    const item: NavItem = { index, id: ch.id, label };
    if (label.kind === "chapter" || label.kind === "section") {
      const g = open(`ch${label.chapterNo}`, `Chapter ${label.chapterNo}`);
      // The opening page names the chapter; a chapter without one keeps the bare number.
      if (label.kind === "chapter") g.heading = `Chapter ${label.chapterNo}: ${label.title}`;
      g.items.push(item);
    } else if (label.kind === "appendix") {
      open("appendices", "Appendices").items.push(item);
    } else if (label.kind === "front") {
      open("front", "Front matter").items.push(item);
    } else {
      // Consecutive unnumbered pages share one group; a headed group in between starts a new one.
      let g = groups[groups.length - 1];
      if (!g || g.heading !== null) {
        g = { key: `plain${groups.length}`, heading: null, items: [] };
        groups.push(g);
      }
      g.items.push(item);
    }
  });
  return groups;
}

/**
 * Every page's label, numbered by its part when the pack declares parts and its ids declare no numbers of their
 * own: the third page of the second part reads "2.3 Title", as a book numbers its sections. A pack whose ids
 * carry numbers (the Rust book's ch03-02) keeps them, and is never given a second numbering.
 */
export function packLabels(
  chapters: readonly Pick<Chapter, "id" | "title">[],
  parts?: readonly PackPart[],
): Map<string, ChapterLabel> {
  const labels = new Map(chapters.map((ch) => [ch.id, chapterLabel(ch.id, ch.title)] as const));
  if (!parts?.length || [...labels.values()].some((l) => l.number !== null)) return labels;
  const partOf = partsByChapter(chapters, parts);
  const seq = new Map<string, number>();
  for (const ch of chapters) {
    const part = partOf.get(ch.id);
    if (!part) continue;
    const partNo = parts.indexOf(part) + 1;
    const n = (seq.get(part.first) ?? 0) + 1;
    seq.set(part.first, n);
    const number = `${partNo}.${n}`;
    labels.set(ch.id, { kind: "section", number, title: ch.title, text: `${number} ${ch.title}`, chapterNo: partNo });
  }
  return labels;
}

function groupByParts(chapters: readonly Pick<Chapter, "id" | "title">[], parts: readonly PackPart[]): NavGroup[] {
  const partOf = partsByChapter(chapters, parts);
  const labels = packLabels(chapters, parts);
  const groups: NavGroup[] = [];
  chapters.forEach((ch, index) => {
    const part = partOf.get(ch.id);
    const key = part ? `part:${part.first}` : "unparted";
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) {
      g = { key, heading: part ? part.title : null, items: [] };
      groups.push(g);
    }
    g.items.push({ index, id: ch.id, label: labels.get(ch.id) ?? chapterLabel(ch.id, ch.title) });
  });
  return groups;
}

/**
 * Which pages the jump list marks in words. A mark is worth reading only where it tells pages apart: when guided
 * lessons are the minority (the Rust book), they are marked; when nearly every page is one (the Python pack, 125
 * of 128), marking them all was noise, so the few reading pages are marked instead.
 */
export function lessonMarking(teachableCount: number, pageCount: number): "lessons" | "readings" {
  return teachableCount * 2 <= pageCount ? "lessons" : "readings";
}

/** A page's text in the jump list, with its marks as words: a screen reader reads an option's text, not its styling. */
export function navOptionText(
  label: ChapterLabel,
  status: { teachable: boolean; completed: boolean; locked?: boolean },
  marking: "lessons" | "readings" = "lessons",
): string {
  const lesson =
    marking === "lessons" ? (status.teachable ? " (guided lesson)" : "") : status.teachable ? "" : " (reading)";
  return `${status.completed ? "✓ " : ""}${status.locked ? "🔒 " : ""}${label.text}${lesson}${status.locked ? " (full pack)" : ""}`;
}
