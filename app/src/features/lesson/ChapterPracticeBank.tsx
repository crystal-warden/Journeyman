import { useState } from "react";
import type { ContentBankEntry, Chapter, LedgerWorkKind } from "../../types";
import { getChapterPacing } from "../../utils/timeSeriesPacing";
import { QuizComponent } from "./QuizComponent";
import { ExerciseComponent } from "./ExerciseComponent";
import { FlashcardsComponent } from "./FlashcardsComponent";
import { PitfallsComponent } from "./PitfallsComponent";
import { WorkedExamplesComponent } from "./WorkedExamplesComponent";
import { DomainTrackComponent } from "./DomainTrackComponent";
import { ChapterPacingCard } from "./ChapterPacingCard";

type PracticeSubTab = "quizzes" | "flashcards" | "pitfalls" | "examples";

function PracticeSubTabNav({
  practiceSubTab,
  flashcardsCount,
  pitfallsCount,
  examplesCount,
  setPracticeSubTab,
}: {
  practiceSubTab: PracticeSubTab;
  flashcardsCount: number;
  pitfallsCount: number;
  examplesCount: number;
  setPracticeSubTab: (tab: PracticeSubTab) => void;
}) {
  return (
    <div
      style={{
        display: "flex",
        gap: "6px",
        marginBottom: "14px",
        flexWrap: "wrap",
        borderBottom: "1px solid var(--border-color)",
        paddingBottom: "8px",
      }}
    >
      <button
        className={`btn ${practiceSubTab === "quizzes" ? "btn-primary" : ""}`}
        onClick={() => setPracticeSubTab("quizzes")}
        style={{ fontSize: "0.78rem", padding: "4px 10px" }}
      >
        🧠 Quizzes & Exercises
      </button>
      {flashcardsCount > 0 && (
        <button
          className={`btn ${practiceSubTab === "flashcards" ? "btn-primary" : ""}`}
          onClick={() => setPracticeSubTab("flashcards")}
          style={{ fontSize: "0.78rem", padding: "4px 10px" }}
        >
          🎴 Flashcards ({flashcardsCount})
        </button>
      )}
      {pitfallsCount > 0 && (
        <button
          className={`btn ${practiceSubTab === "pitfalls" ? "btn-primary" : ""}`}
          onClick={() => setPracticeSubTab("pitfalls")}
          style={{ fontSize: "0.78rem", padding: "4px 10px" }}
        >
          ⚠️ Common Pitfalls ({pitfallsCount})
        </button>
      )}
      {examplesCount > 0 && (
        <button
          className={`btn ${practiceSubTab === "examples" ? "btn-primary" : ""}`}
          onClick={() => setPracticeSubTab("examples")}
          style={{ fontSize: "0.78rem", padding: "4px 10px" }}
        >
          💡 Worked Examples ({examplesCount})
        </button>
      )}
    </div>
  );
}

export function ChapterPracticeBank({
  contentBankEntry,
  currentChapter,
  progressChapterId,
  onWorkEvent,
  onQuizSetComplete,
  onAttempt,
}: {
  contentBankEntry: ContentBankEntry;
  currentChapter?: Chapter;
  progressChapterId?: string;
  onWorkEvent?: (kind: LedgerWorkKind, detail?: string) => void;
  onQuizSetComplete?: () => void;
  onAttempt: () => void;
}) {
  const [practiceSubTab, setPracticeSubTab] = useState<PracticeSubTab>("quizzes");

  const pacing = currentChapter?.id ? getChapterPacing(progressChapterId ?? currentChapter.id) : null;

  // Every question of the set, at once. They used to unlock three at a time with reading time, so a set of four
  // looked finished at three and grew a question after its "last" answer (2026-10-14); the
  // questions are preparatory, and a learner should see the whole set they are asked to finish.
  const availableQuizzes = contentBankEntry.quizzes ?? [];

  const flashcardsCount = contentBankEntry.flashcards?.length || 0;
  const pitfallsCount = contentBankEntry.pitfalls?.length || 0;
  const examplesCount = contentBankEntry.worked_examples?.length || 0;

  return (
    <div
      className="content-bank-practice-card"
      style={{
        marginTop: "24px",
        padding: "16px",
        background: "var(--bg-panel)",
        borderRadius: "8px",
        border: "1px solid var(--border-color)",
        minWidth: 0,
        overflowWrap: "anywhere",
      }}
    >
      {/* Adaptive Pacing & Time-Series Indicator */}
      {pacing && <ChapterPacingCard pacing={pacing} availableQuizCount={availableQuizzes.length} />}

      <h3
        style={{
          fontSize: "1rem",
          fontWeight: 700,
          marginBottom: "12px",
          color: "var(--text-primary)",
          overflowWrap: "anywhere",
        }}
      >
        🧠 Chapter Practice & Study Bank ({currentChapter?.title || contentBankEntry.title})
      </h3>

      {/* Sub-tab Navigation Pills */}
      <PracticeSubTabNav
        practiceSubTab={practiceSubTab}
        flashcardsCount={flashcardsCount}
        pitfallsCount={pitfallsCount}
        examplesCount={examplesCount}
        setPracticeSubTab={setPracticeSubTab}
      />

      {/* Tab Views */}
      {practiceSubTab === "quizzes" && (
        <>
          {availableQuizzes && availableQuizzes.length > 0 && (
            <QuizComponent
              // Keyed by chapter: without it the component stayed mounted across chapters and its
              // set-complete flag, graded set, and position carried over, so after one chapter's
              // set completed no later chapter's set could fire `quiz_set_complete`.
              key={currentChapter?.id || "default"}
              quizzes={availableQuizzes}
              chapterId={progressChapterId ?? currentChapter?.id ?? "default"}
              onAttempt={onAttempt}
              onWorkEvent={onWorkEvent}
              onQuizSetComplete={onQuizSetComplete}
            />
          )}

          {contentBankEntry.exercises && contentBankEntry.exercises.length > 0 && (
            <ExerciseComponent exercises={contentBankEntry.exercises} hints={contentBankEntry.hints} />
          )}
        </>
      )}

      {practiceSubTab === "flashcards" && contentBankEntry.flashcards && (
        <FlashcardsComponent
          key={currentChapter?.id || "default"}
          flashcards={contentBankEntry.flashcards}
          chapterId={progressChapterId ?? currentChapter?.id ?? "default"}
          onAttempt={onAttempt}
        />
      )}

      {practiceSubTab === "pitfalls" && contentBankEntry.pitfalls && (
        <PitfallsComponent pitfalls={contentBankEntry.pitfalls} />
      )}

      {practiceSubTab === "examples" && contentBankEntry.worked_examples && (
        <WorkedExamplesComponent examples={contentBankEntry.worked_examples} />
      )}

      {/* Domain-Specific Learning Track Selector */}
      {contentBankEntry.worked_examples && <DomainTrackComponent examples={contentBankEntry.worked_examples} />}
    </div>
  );
}
