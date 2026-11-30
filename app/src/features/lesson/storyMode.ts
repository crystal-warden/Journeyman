/**
 * Story mode: whether a lesson's story is shown in full or folded away.
 *
 * Lessons are written so the story is optional (2026-10-08): each brief tells its story first,
 * then a `**This lesson.**` paragraph states the task on its own (what you write, what the pack supplies,
 * what you can explain afterward). A learner who wants only the task chooses "brief": the story above that
 * paragraph folds into a "Why this matters" aside they can open. The pack's checker guarantees that every
 * gate name and checked output appears outside the story, so nothing needed to pass is ever folded away.
 *
 * Stored per learner in localStorage, like the other display preferences; a storage failure falls back to
 * "full", the way the lessons were written.
 */

import { useEffect, useState } from "react";

export type StoryMode = "full" | "brief";

const STORY_MODE_KEY = "journeyman.storyMode";
const CHANGED = "journeyman:story-mode";
const TASK_MARKER = "**This lesson.**";

function readStoryMode(): StoryMode {
  try {
    return localStorage.getItem(STORY_MODE_KEY) === "brief" ? "brief" : "full";
  } catch {
    return "full";
  }
}

/** The learner's story mode, kept in step across every component that shows lesson text. */
export function useStoryMode(): [StoryMode, (mode: StoryMode) => void] {
  const [mode, setMode] = useState<StoryMode>(readStoryMode);
  useEffect(() => {
    const sync = () => setMode(readStoryMode());
    // A change in another window of the app arrives as a storage event (a null key is a cleared store).
    const fromOtherWindow = (e: StorageEvent) => {
      if (e.key === STORY_MODE_KEY || e.key === null) sync();
    };
    window.addEventListener(CHANGED, sync);
    window.addEventListener("storage", fromOtherWindow);
    return () => {
      window.removeEventListener(CHANGED, sync);
      window.removeEventListener("storage", fromOtherWindow);
    };
  }, []);
  const update = (next: StoryMode) => {
    try {
      localStorage.setItem(STORY_MODE_KEY, next);
    } catch {
      // The choice still applies for this session.
    }
    setMode(next);
    window.dispatchEvent(new Event(CHANGED));
  };
  return [mode, update];
}

/**
 * Splits a step's text into its story and its task at the `**This lesson.**` paragraph. A step without that
 * paragraph has no story to fold (later steps are all task), so it returns the whole text as the task.
 */
export function splitStory(text: string): { story: string; task: string } {
  const at = text.indexOf(TASK_MARKER);
  if (at <= 0) return { story: "", task: text };
  const story = text.slice(0, at).trim();
  return story ? { story, task: text.slice(at) } : { story: "", task: text };
}
