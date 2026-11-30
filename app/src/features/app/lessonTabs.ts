/**
 * Which editor tabs stay open when the lesson changes. Every lesson brings files and the learner opens them, and
 * nothing closed them: a learner reached the last act with about 115 tabs. A tab closes when the lesson it
 * was opened for is behind the learner, its file holds nothing the learner wrote, and the new lesson does not use it.
 * Tabs with edits (saved or not), the entry file and every tab opened for the new lesson stay.
 */
export function tabsAfterLessonChange({
  open,
  openedFor,
  newLesson,
  newLessonFiles,
  edited,
  dirty,
  entry,
}: {
  open: readonly string[];
  /** The lesson each tab was opened under. A tab missing from the map was opened before lessons were tracked. */
  openedFor: Readonly<Record<string, string | null | undefined>>;
  newLesson: string;
  /** The files the new lesson brings (gate and starter). */
  newLessonFiles: ReadonlySet<string>;
  /** Files whose text the learner has changed at any point. */
  edited: ReadonlySet<string>;
  /** Files whose buffer is not yet on disk. */
  dirty: ReadonlySet<string>;
  entry?: string;
}): string[] {
  return open.filter((path) => {
    if (path === entry) return true;
    if (edited.has(path) || dirty.has(path)) return true;
    if (newLessonFiles.has(path)) return true;
    return openedFor[path] === newLesson;
  });
}
