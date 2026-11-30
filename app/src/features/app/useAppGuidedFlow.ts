import { useState, useEffect, useMemo, createElement } from "react";
import { noteActiveDay } from "../../utils/activeDays";
import { useGuidedFlow } from "../../flows/useGuidedFlow";
import { flowForChapter, chapterIsTeachable, type LessonFlow } from "../../flows/registry";
import {
  loadLessonDetours,
  packQualifiedChapterId,
  progressChapterKey,
  type LoadedPack,
  type PackState,
  type LessonDetours,
} from "../../content/packLoader";
import { lockDetours, semanticLessonsStatus } from "../../flows/lock";
import { lockedRouteVia } from "../../flows/kernelClient";
import { deliverAll } from "../../flows/observedEvents";
import { isQuizSetComplete } from "../../flows/quizSetState";
import { useStudySession } from "../../ledger/useStudySession";
import { DetourSuggestions } from "../../components/DetourSuggestions";
import type { Chapter, ContentBankEntry, LedgerWorkKind } from "../../types";

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

export function useAppGuidedFlow({
  pack,
  packState,
  chapters,
  locked,
}: {
  pack: LoadedPack | null;
  packState: PackState;
  chapters: Chapter[];
  /** Chapters past the pack's free sample while it is not activated: their lessons do not load. */
  locked?: ReadonlySet<string>;
}) {
  const [activeChapterIndex, setActiveChapterIndex] = useState<number>(0);
  // The page on screen. The reader goes anywhere; the lesson does not follow it.
  const currentChapter = chapters[activeChapterIndex];
  // The lesson the learner works in: the working lesson (the first whose gates are not yet satisfied), set by the
  // app from the learner's completions, never from the page on screen. Reading ahead or back changes nothing here,
  // so a learner who reads the whole book first is still on lesson 1 until its gates pass. With
  // no working lesson (every lesson done, or a pack without lessons) the page's own lesson is shown.
  const [workingChapterId, setLessonChapterId] = useState<string | null>(null);
  const lessonChapter =
    (workingChapterId ? chapters.find((c) => c.id === workingChapterId) : undefined) ?? currentChapter;

  // The workspace column shows one of two surfaces, the file Editor or the Flow Lab. A pack that
  // teaches flow authoring (any chapter declares `flow_lab`) gets the toggle; the mode defaults to
  // whatever the current chapter is built for, so a flow-authoring chapter opens straight into the
  // (The Flow Lab capstone is created below, after the mentor, so its validation-error card can hand
  // an error to the mentor — see `flowLab`.)
  const packUsesFlowLab = useMemo(
    () => Object.values(pack?.contentBank ?? {}).some((e: ContentBankEntry) => Boolean(e?.flow_lab)),
    [pack],
  );
  const [workspaceMode, setWorkspaceMode] = useState<"editor" | "flowlab">("editor");
  // Reset the default surface when the chapter changes (React's "adjust state during render" pattern,
  // not an effect, so there's no cascading re-render): a flow-authoring chapter opens into the Flow
  // Lab, a file chapter into the Editor. A manual toggle within a chapter still sticks.
  const [workspaceModeChapter, setWorkspaceModeChapter] = useState<string | undefined>(undefined);
  if (lessonChapter?.id !== workspaceModeChapter) {
    setWorkspaceModeChapter(lessonChapter?.id);
    const wants = !!pack?.contentBank?.[lessonChapter?.id ?? ""]?.flow_lab;
    setWorkspaceMode(packUsesFlowLab && wants ? "flowlab" : "editor");
  }

  // Guided Path — the lesson flow for the ACTIVE chapter, fetched from the loaded content pack
  // (an authored per-chapter lesson, or null: reading-only chapter, pack gap, or no pack at all)
  // and executed by whichever routing kernel is plugged in. The steps, their prose and every
  // transition are PACK DATA; nothing about any curriculum is compiled into this shell.
  const [activeFlow, setActiveFlow] = useState<LessonFlow | null>(null);
  // A lesson's detour artifacts (curated suggestions + routing lock), loaded on demand when it
  // becomes active. Both optional: a lesson with neither is an ordinary deterministic lesson.
  const [detours, setDetours] = useState<LessonDetours>({
    suggest: null,
    lock: null,
    lockBytes: null,
  });
  const chapterLocked = !!lessonChapter && (locked?.has(lessonChapter.id) ?? false);
  useEffect(() => {
    let cancelled = false;
    void flowForChapter(pack, chapterLocked ? undefined : lessonChapter?.id).then((flow) => {
      if (!cancelled) setActiveFlow(flow);
    });
    return () => {
      cancelled = true;
    };
  }, [pack, lessonChapter?.id, chapterLocked]);
  useEffect(() => {
    let cancelled = false;
    // Always resolve through the async path (empty when there is no pack/lesson) so the state
    // update never happens synchronously inside the effect — a lesson with no detours clears the
    // surface, a lesson with them loads its floor table + lock.
    const load =
      pack && activeFlow
        ? loadLessonDetours(pack, activeFlow.id)
        : Promise.resolve<LessonDetours>({
            suggest: null,
            lock: null,
            lockBytes: null,
          });
    void load.then((d) => {
      if (!cancelled) setDetours(d);
    });
    return () => {
      cancelled = true;
    };
  }, [pack, activeFlow]);

  // The DEVICE embedder identity, resolved once — [id, probeVec] or null for no embedder. It gates
  // the capable tier: a device whose embedder does not reproduce a lock's pinned fingerprint routes
  // by the lexical floor path, never by vectors it would compute differently (P1's discipline).
  const [embedderIdentity, setEmbedderIdentity] = useState<readonly [string, number[]] | null>(null);
  useEffect(() => {
    if (!isTauri) return; // no native embedder off-desktop — stays null, floor path
    let cancelled = false;
    void (async () => {
      try {
        const { invoke } = await import("@tauri-apps/api/core");
        const id = await invoke<readonly [string, number[]] | null>("embedder_identity");
        if (!cancelled) setEmbedderIdentity(id);
      } catch {
        /* no embedder resolvable -> floor path */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // The ledger's flow identity binds the lock when the lesson has one (see lessonFlowHash).
  const guidedFlow = useGuidedFlow(activeFlow, detours.lockBytes);

  // Why there is no checklist right now, in words — the shell never pretends. Each absent piece
  // (pack, kernel, lesson) is a named state, not a silent degrade.
  const guidedNotice: string | null =
    packState.status === "loading"
      ? "Loading the content pack…"
      : packState.status === "none"
        ? `No content pack is loaded — this is a bare shell. (${packState.reason})`
        : // A book-only pack brings no lessons at all, so no chapter lacks one: nothing to explain on any page.
          pack && !pack.manifest.files.lessons_dir
          ? null
          : chapterLocked
            ? "This lesson is part of the full pack. The free sample's lessons are open; this one opens once the pack is activated."
            : !guidedFlow.kernelAvailable
              ? "No routing kernel is installed, so this pack's guided steps cannot run. The chapter and practice material still apply."
              : activeFlow === null
                ? pack && chapterIsTeachable(pack, lessonChapter?.id)
                  ? "This chapter's lesson is missing from the content pack — a pack gap, not a design choice."
                  : "This chapter is reading material — no guided steps. The practice items below still apply."
                : null;

  const packNotice: string | null =
    packState.status === "loading"
      ? "Loading the content pack…"
      : packState.status === "none"
        ? packState.reason
        : null;

  // The practice ledger records WORK THE APP OBSERVED — compile results, graded quizzes, lesson
  // steps — never a claim the learner made. See src/ledger/chain.ts for what that does and does
  // not prove. Identity is bound twice: the chapter id is PACK-QUALIFIED ("rust-book@1.0.0:ch04…"
  // — a transcript claiming 'studied ch04' is incomplete without whose ch04), and the flow
  // identity is the sha256 of the lesson document actually followed.
  const studySession = useStudySession(
    packQualifiedChapterId(pack, lessonChapter?.id),
    guidedFlow.docHash || (activeFlow ? `unhashed:${activeFlow.id}` : "no_flow"),
  );

  const guidedSteps = useMemo(
    () =>
      guidedFlow.steps.map((step) => {
        // A terminal step (nothing left to await) is DONE while you stand on it — "moved past it"
        // never happens for the last step. The first hands-on test hit exactly this: the learner
        // finished the lesson and the UI showed the final step forever Active at 60%.
        const restingOnTerminal = step.current && step.awaiting.length === 0;
        return {
          id: step.id,
          title: step.title,
          desc: step.body,
          // A step reads as done once the learner has moved past it (or finished on it).
          completed: (step.visited && !step.current) || restingOnTerminal,
          // Only the step the learner is on is "Active"; the rest are still ahead.
          status:
            step.current && !restingOnTerminal
              ? ("active" as const)
              : step.visited
                ? ("done" as const)
                : ("todo" as const),
        };
      }),
    [guidedFlow.steps],
  );

  // Observed work goes to the ledger. Recorded because the app watched it happen, not because
  // anyone said it happened.
  // Work belongs to the lesson unless it was done on a page (a quiz graded in the reader), which names its own.
  const recordWork = (kind: LedgerWorkKind, detail?: string, chapterId: string | undefined = lessonChapter?.id) => {
    // The day counts toward the Library's weekly rhythm, kept on this device only.
    noteActiveDay();
    studySession.record({
      kind,
      detail,
      chapterId: packQualifiedChapterId(pack, chapterId),
    });
  };
  // True when the page on screen is the lesson's own page: only then is what the reader observes (a graded quiz,
  // a finished question set) the lesson's work.
  const onLessonPage = !!currentChapter && currentChapter.id === lessonChapter?.id;

  // The one route from an observation to the lesson flow. Every caller hands over events the app
  // WATCHED happen (a cargo exit status, a mentor answer that rendered, a graded quiz) — there is
  // deliberately no path from a learner's claim to an emit. The predecessor here let a ticked
  // checkbox emit whatever the current step awaited, which made every flow_step record downstream
  // a self-report; the checkboxes are display-only now, and only real advances are recorded.
  const emitObserved = async (events: readonly string[]) => {
    const advanced = await deliverAll(guidedFlow.emit, events);
    for (const stepId of advanced) {
      recordWork("flow_step", stepId);
    }
  };

  // Observed work from the reader panel (quiz grades today). The grade goes to the ledger as
  // before; a graded quiz is ALSO a flow observation, so lessons may gate a step on it.
  const handleWorkEvent = (kind: LedgerWorkKind, detail?: string) => {
    recordWork(kind, detail, currentChapter?.id);
    if (kind === "quiz_graded" && onLessonPage) void emitObserved(["quiz_graded"]);
  };

  // A learner CONFIRMED a concept detour — an observed UI action (like grading a quiz), not a
  // self-asserted claim, so it is recorded: a flow_step whose detail is visibly semantic (which
  // engine chose it, its score/margin, confirm-mode) and states whether it also advanced the flow
  // position. Best-effort advance: the kernel moves position only when the current step offers the
  // detour edge; the record is honest either way (`advanced` says which).
  const takeDetour = async (detourId: string, via: "curated" | "locked", score?: number, margin?: number) => {
    const next = await guidedFlow.emit(detourId);
    studySession.record({
      kind: "flow_step",
      detail: JSON.stringify({
        step: detourId,
        via,
        mode: "confirm",
        advanced: next !== null,
        ...(score != null ? { score: Number(score.toFixed(4)) } : {}),
        ...(margin != null ? { margin: Number(margin.toFixed(4)) } : {}),
      }),
      chapterId: packQualifiedChapterId(pack, lessonChapter?.id),
    });
  };

  // The capable-tier router: route the learner's own words against the lock via the certified
  // kernel router — but ONLY when `semantic_lessons` is active, i.e. the device embedder is present
  // AND reproduces this lock's pinned fingerprint (semanticLessonsStatus). Every other status
  // (no embedder, fingerprint mismatch, no lock) leaves this undefined and the surface uses the
  // lexical floor lookup — never vectors this device would compute differently than the lock.
  const semanticStatus = semanticLessonsStatus(detours.lock, embedderIdentity);
  const semanticSuggest =
    semanticStatus === "active" && detours.lock
      ? async (text: string) => {
          const lock = detours.lock!;
          const { invoke } = await import("@tauri-apps/api/core");
          const vecs = await invoke<number[][] | null>("embed_texts", {
            texts: [text],
          });
          if (!vecs || !vecs[0]) return null;
          const vec = vecs[0];
          const semEdges = lockDetours(lock).map((d) => [d, d] as [string, string]);
          const decision = await lockedRouteVia(text, semEdges, lock, () => vec);
          if (!decision) return null;
          return {
            detourId: decision.target,
            score: decision.info.score,
            margin: decision.info.margin,
            belowFloor: false,
            via: "locked" as const,
          };
        }
      : undefined;

  const detourSurface =
    detours.suggest && detours.suggest.length > 0
      ? createElement(DetourSuggestions, {
          detours: detours.suggest,
          getContent: (id: string) => guidedFlow.graph?.nodes[id]?.instruction ?? null,
          onConfirm: (id: string, via: "curated" | "locked", score?: number, margin?: number) =>
            void takeDetour(id, via, score, margin),
          semanticSuggest,
        })
      : null;

  // Quiz-set completion is STATE, not a one-shot moment. The quiz is visible for the whole chapter, so
  // a learner may finish it before reaching the step that waits on it; without this, that event was
  // spent early and a model-less device could never complete the lesson. Whenever the current step
  // awaits `quiz_set_complete` and this chapter's set is already recorded complete, deliver it again.
  // The PROGRESS key (pack:chapter), not the ledger's versioned id: completion must survive a pack
  // update. The same key scopes lesson position, spaced repetition, and pacing (progressChapterKey).
  // The page's key marks the page's question set; the lesson's key is what the lesson waits on.
  const quizSetChapterKey = progressChapterKey(pack, currentChapter?.id);
  const lessonQuizSetKey = progressChapterKey(pack, lessonChapter?.id);
  const awaitsQuizSet = guidedFlow.awaiting.includes("quiz_set_complete");
  const guidedStep = guidedFlow.current; // a state string (the step id), not a ref
  useEffect(() => {
    if (awaitsQuizSet && isQuizSetComplete(lessonQuizSetKey)) {
      void emitObserved(["quiz_set_complete"]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- emitObserved is a new function each render, so listing it would re-deliver quiz_set_complete on every render instead of when the step or quiz state changes
  }, [awaitsQuizSet, lessonQuizSetKey, guidedStep]);

  return {
    activeChapterIndex,
    setActiveChapterIndex,
    currentChapter,
    lessonChapter,
    setLessonChapterId,
    onLessonPage,
    packUsesFlowLab,
    workspaceMode,
    setWorkspaceMode,
    activeFlow,
    guidedFlow,
    guidedNotice,
    packNotice,
    studySession,
    guidedSteps,
    recordWork,
    emitObserved,
    handleWorkEvent,
    detourSurface,
    quizSetChapterKey,
  };
}
