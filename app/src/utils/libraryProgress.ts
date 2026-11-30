import { readFlowProgress } from "../flows/flowProgress";
import { readRecord } from "../records/store";

export interface PackProgressInfo {
  completed: number;
  total: number;
  hasProgress: boolean;
}

type FlowProgressMap = Record<string, { current?: string; visited?: string[] }>;

export function computePackProgress(
  packId: string,
  declaredTotal?: number,
  flowProgress: FlowProgressMap = readFlowProgress(),
  quizSetComplete: string[] = readQuizSetCompleteFromStorage(),
): PackProgressInfo {
  const { completed: completedChapters, active: activeChapters } = collectChapterProgress(
    packId,
    flowProgress,
    quizSetComplete,
  );
  const completed = completedChapters.size;
  const total = declaredTotal ?? 0;
  const hasProgress = activeChapters.size > 0 || completed > 0;

  return {
    completed,
    total,
    hasProgress,
  };
}

/** The ids of this pack's chapters the learner has finished (lesson done, or quiz set answered). */
const TERMINAL_STEPS = ["complete", "done"];

export function completedChapterIds(
  packId: string,
  flowProgress: FlowProgressMap = readFlowProgress(),
  quizSetComplete: string[] = readQuizSetCompleteFromStorage(),
  teachable?: ReadonlySet<string>,
): Set<string> {
  return collectChapterProgress(packId, flowProgress, quizSetComplete, teachable).completed;
}

function collectChapterProgress(
  packId: string,
  flowProgress: FlowProgressMap,
  quizSetComplete: string[],
  teachable?: ReadonlySet<string>,
): { completed: Set<string>; active: Set<string> } {
  const completedChapters = new Set<string>();
  const activeChapters = new Set<string>();

  const packPrefix = `${packId}:`;
  const packAtPrefix = `${packId}@`;

  for (const item of quizSetComplete) {
    if (typeof item === "string") {
      // A finished question set completes a chapter that has no guided lesson. A chapter with one is complete only
      // when its lesson is: answering the questions of a lesson whose work was not done moved the workspace on and
      // retired that lesson's tests (2026-10-15).
      let chapter: string | null = null;
      if (item.startsWith(packPrefix)) {
        chapter = item.slice(packPrefix.length);
      } else if (item.startsWith(packAtPrefix)) {
        const colonIdx = item.indexOf(":");
        if (colonIdx > 0) chapter = item.slice(colonIdx + 1);
      }
      if (chapter !== null) {
        activeChapters.add(chapter);
        if (!teachable?.has(chapter)) completedChapters.add(chapter);
      }
    }
  }

  for (const [key, pos] of Object.entries(flowProgress)) {
    if (key.startsWith(packPrefix)) {
      const chapter = key.slice(packPrefix.length);
      if (pos) {
        if (Array.isArray(pos.visited) && pos.visited.length > 0) {
          activeChapters.add(chapter);
          // A lesson ends on its terminal step: `complete` in every pack's flows (check_lesson requires it), `done`
          // in older ones. Recognizing only `done` left every gated lesson incomplete here, so the content bar and the
          // working lesson (src/portfolio/workingLesson.ts) saw only question sets finish (2026-10-14).
          const visited = pos.visited;
          if (TERMINAL_STEPS.some((s) => visited.includes(s) || pos.current === s)) {
            completedChapters.add(chapter);
          }
        }
      }
    }
  }

  return { completed: completedChapters, active: activeChapters };
}

export function readQuizSetCompleteFromStorage(): string[] {
  const parsed = readRecord("quiz_set_complete");
  return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
}
