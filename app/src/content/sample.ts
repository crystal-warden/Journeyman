/**
 * A pack's free sample and its content map (manifest `sample` and `parts`).
 *
 * A pack may declare that its chapters up to and including `sample.through` are free. Until the pack is
 * activated, every later chapter is LOCKED: it stays in the content map, with its title and what its part
 * teaches, so a learner sees the whole course before choosing to buy, but its reading and its guided lesson do
 * not open. A pack that declares no sample is wholly open, as every pack was before.
 *
 * `parts` names the course's large divisions (acts) and what each teaches. Each part starts at the chapter its
 * `first` names and runs until the next part starts; the chapter list is grouped by them.
 *
 * The lock is a shell rule, not protection: an unactivated pack's files are on the device. It decides what the app offers, honestly labelled.
 */
import type { Chapter } from "../types";

export interface PackSample {
  /** The last free chapter id, in corpus order. */
  through: string;
  /** One line shown with locked chapters, e.g. "Act I is free; the full pack unlocks Acts II to V." */
  note?: string;
}

export interface PackPart {
  title: string;
  /** What the part teaches, in a sentence or two: the content map's promise. */
  summary?: string;
  /** The corpus id of the part's first chapter. */
  first: string;
}

/**
 * The chapter ids an unactivated learner may not open. Empty when the pack is activated or has no sample, and always
 * empty in a build without paid packs, which has no way to activate a pack, so a pack is never treated as locked there.
 */
export function lockedChapterIds(
  chapters: readonly Pick<Chapter, "id">[],
  sample: PackSample | undefined,
  activated: boolean,
  paidPacks: boolean,
): ReadonlySet<string> {
  if (!paidPacks || activated || !sample) return new Set();
  const at = chapters.findIndex((c) => c.id === sample.through);
  // A sample naming no chapter is a pack error the validator reports; lock nothing rather than everything.
  if (at < 0) return new Set();
  return new Set(chapters.slice(at + 1).map((c) => c.id));
}

/** The part each chapter belongs to, by position: chapters before the first declared part belong to none. */
export function partsByChapter(
  chapters: readonly Pick<Chapter, "id">[],
  parts: readonly PackPart[] | undefined,
): Map<string, PackPart> {
  const out = new Map<string, PackPart>();
  if (!parts?.length) return out;
  const starts = new Map(parts.map((p) => [p.first, p]));
  let current: PackPart | undefined;
  for (const c of chapters) {
    current = starts.get(c.id) ?? current;
    if (current) out.set(c.id, current);
  }
  return out;
}
