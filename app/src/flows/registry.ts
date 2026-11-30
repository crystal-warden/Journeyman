import type { LoadedPack } from "../content/packLoader";

/**
 * Lesson resolution over a LOADED PACK — no lesson is compiled into the shell.
 *
 * The previous registry eagerly glob-imported `lessons/*.md`, which welded the curriculum into
 * the shell. Lessons are pack data now: fetched per chapter on demand (only the active
 * chapter's lesson is ever needed), cached, and resolved against the pack's own worklists.
 *
 * Resolution has three honest outcomes:
 *   - an authored lesson for this chapter — use it;
 *   - a chapter the pack declares READING-ONLY — null, deliberately: prose has no observable
 *     event, and a lesson that can only be ticked through is self-report theater;
 *   - a teachable chapter whose lesson is missing or unfetchable — null, and the UI says the
 *     pack has a gap rather than inventing a fallback lesson the pack never shipped.
 */

export interface LessonFlow {
  id: string;
  text: string;
  /**
   * Where the learner's position in this lesson is saved: `packId:chapterId` (see
   * progressChapterKey). `id` stays the bare chapter id because it also names the lesson's files
   * (detours, locks). Absent ⇒ position is saved under `id`, the pre-namespacing behavior.
   */
  progressKey?: string;
}

const lessonCache = new Map<string, LessonFlow | null>();

/** Test seam: the cache is keyed per pack+chapter, but tests swap packs wholesale. */
export function resetLessonCacheForTests(): void {
  lessonCache.clear();
}

export async function flowForChapter(
  pack: LoadedPack | null,
  chapterId: string | undefined,
): Promise<LessonFlow | null> {
  if (!pack || !chapterId) return null;
  const lessonsDir = pack.manifest.files.lessons_dir;
  if (!lessonsDir) return null;
  if (pack.worklists.readingOnly.includes(chapterId)) return null;

  const cacheKey = `${pack.manifest.id}@${pack.manifest.version}/${chapterId}`;
  if (lessonCache.has(cacheKey)) return lessonCache.get(cacheKey)!;

  let resolved: LessonFlow | null = null;
  try {
    const res = await fetch(`${pack.baseUrl}/${lessonsDir}${chapterId}.md`);
    if (res.ok) {
      const text = await res.text();
      // Vite's dev server answers 200 with index.html for missing files; a lesson is a flow
      // document, and a flow document starts with frontmatter.
      if (text.startsWith("---")) {
        resolved = {
          id: chapterId,
          text,
          progressKey: `${pack.manifest.id}:${chapterId}`,
        };
      }
    }
  } catch {
    resolved = null;
  }
  lessonCache.set(cacheKey, resolved);
  return resolved;
}

/** True when the pack SAYS this chapter should have a lesson (used to tell gap from design). */
export function chapterIsTeachable(pack: LoadedPack | null, chapterId: string | undefined): boolean {
  if (!pack || !chapterId) return false;
  return pack.worklists.teachable.includes(chapterId);
}
