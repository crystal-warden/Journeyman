import { useState } from "react";

/** The learner's last fold or unfold of the help column, remembered per computer like the other layout choices. */
export const FOLD_KEY = "journeyman.helpColumn.folded";

function readStored(): boolean | null {
  try {
    const v = window.localStorage.getItem(FOLD_KEY);
    return v === "1" ? true : v === "0" ? false : null;
  } catch {
    return null;
  }
}

function writeStored(folded: boolean) {
  try {
    window.localStorage.setItem(FOLD_KEY, folded ? "1" : "0");
  } catch {
    /* a convenience only */
  }
}

/** What the right column holds now, which is what the automatic fold decides by. */
export interface HelpColumnContents {
  /** A local model runs and the mentor has its tab. */
  mentor: boolean;
  /** A lesson is on show in the column. */
  lesson: boolean;
  /** The last run on this page failed, so the Stuck? help explains it. */
  failure: boolean;
}

/**
 * Whether the column is folded, before the learner has touched it this session. A failed run opens it, so the help
 * is there when it matters. Without a mentor, a column with no lesson and no failure holds only the idle Stuck? note,
 * and folds itself. Otherwise the learner's
 * remembered choice holds, open when there is none: with a mentor or a lesson on show it never folds on its own.
 */
export function autoFolded(c: HelpColumnContents, stored: boolean | null): boolean {
  if (c.failure) return false;
  if (!c.mentor && !c.lesson) return true;
  return stored ?? false;
}

/**
 * The help column's fold. A fold or unfold by hand (the column's button, the View menu, its shortcut, or a move of
 * focus into the column) wins over the automatic one until the app is next launched, and is remembered for the
 * launches after as the choice the automatic fold falls back on.
 */
export function useHelpFold(contents: HelpColumnContents) {
  const [stored] = useState(readStored);
  // This session's choice by hand, or null while the automatic fold decides.
  const [manual, setManual] = useState<boolean | null>(null);
  const folded = manual ?? autoFolded(contents, stored);
  const setFolded = (next: boolean) => {
    setManual(next);
    writeStored(next);
  };
  return {
    folded,
    toggle: () => setFolded(!folded),
    /** Unfold for a move of focus into the column; a no-op when it is open. */
    reveal: () => {
      if (folded) setFolded(false);
    },
    /** What the folded rail's badge says is in the column, or null when it holds nothing worth opening for. */
    badge: contents.failure ? "Help for your failed run is waiting" : contents.lesson ? "A lesson is on show" : null,
  };
}
