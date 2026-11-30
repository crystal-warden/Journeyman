import { useState, useRef } from "react";
import type { ContentBankEntry, LedgerWorkKind, QuizQuestion } from "../../types";
import { logQuizAttempt } from "../../utils/timeSeriesPacing";
import type { Grade } from "../../utils/srs";
import { nextQuestion } from "./quizNav";

function QuizOptionsList({
  allOptions,
  revealed,
  selectedOption,
  quizCorrect,
  handleSelect,
  wrongPicks,
}: {
  allOptions: string[];
  revealed: boolean;
  selectedOption: string | null;
  quizCorrect: string;
  handleSelect: (opt: string) => void;
  /** Options already tried and wrong for this question: marked, and not offered again. */
  wrongPicks: ReadonlySet<string>;
}) {
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "6px",
        marginBottom: "10px",
      }}
    >
      {allOptions.map((opt, i) => {
        let btnBg = "var(--bg-main)";
        let btnBorder = "1px solid var(--border-color)";
        const triedWrong = wrongPicks.has(opt);
        if (triedWrong) {
          btnBg = "var(--error-bg)";
          btnBorder = "1px solid var(--error-color)";
        }
        if (revealed) {
          if (opt === quizCorrect) {
            btnBg = "var(--success-bg)";
            btnBorder = "1px solid var(--success-color)";
          } else if (opt === selectedOption) {
            btnBg = "var(--error-bg)";
            btnBorder = "1px solid var(--error-color)";
          }
        }
        return (
          <button
            key={i}
            onClick={() => handleSelect(opt)}
            disabled={revealed || triedWrong}
            style={{
              textAlign: "left",
              padding: "8px 12px",
              fontSize: "0.85rem",
              borderRadius: "6px",
              background: btnBg,
              border: btnBorder,
              color: "var(--text-primary)",
              cursor: revealed || triedWrong ? "default" : "pointer",
              transition: "all 0.15s ease",
              overflowWrap: "anywhere",
              // Spaces are part of an answer: a quiz on format widths tells '  12' from ' 12' (2026-10-13).
              whiteSpace: "pre-wrap",
            }}
            aria-label={`Option ${i + 1}: ${opt}${triedWrong ? " (tried, not right)" : ""}`}
          >
            {opt}
          </button>
        );
      })}
    </div>
  );
}

/**
 * After the answer: why the right answer is right (`explain`), and, when the learner chose a wrong one, that option's
 * own line (`distractor_why`, aligned with `distractors`). A question without them shows nothing more.
 */
export function QuizExplanation({
  quiz,
  chosen,
  answerShown = true,
}: {
  quiz: QuizQuestion;
  chosen: string | null;
  /** False after a wrong try while the question is still open: the wrong option's line only, never the answer. */
  answerShown?: boolean;
}) {
  const wrongAt = chosen !== null && chosen !== quiz.correct ? quiz.distractors.indexOf(chosen) : -1;
  const why = wrongAt >= 0 ? quiz.distractor_why?.[wrongAt]?.trim() : undefined;
  const explain = answerShown ? quiz.explain?.trim() : undefined;
  if (!explain && !why) return null;
  return (
    <div className="quiz-explain" data-qa="quiz-explain">
      {why && (
        <p className="quiz-explain-why">
          <strong>Your answer:</strong> {why}
        </p>
      )}
      {explain && <p>{explain}</p>}
    </div>
  );
}

const GRADE_BUTTONS: { grade: Grade; label: string; color: string; bg: string }[] = [
  { grade: "again", label: "Again", color: "var(--error-color)", bg: "var(--error-bg)" },
  { grade: "hard", label: "Hard", color: "var(--warning-color)", bg: "var(--warning-bg)" },
  { grade: "good", label: "Good", color: "var(--accent-color)", bg: "var(--accent-bg)" },
  { grade: "easy", label: "Easy", color: "var(--success-color)", bg: "var(--success-bg)" },
];

function QuizGradeButtons({ handleGrade }: { handleGrade: (grade: Grade) => void }) {
  return (
    <div style={{ marginTop: "6px" }}>
      <div
        style={{
          fontSize: "0.75rem",
          color: "var(--text-secondary)",
          marginBottom: "4px",
        }}
      >
        How well did you know it? (sets when it comes back for review)
      </div>
      <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
        {GRADE_BUTTONS.map(({ grade, label, color, bg }) => (
          <button
            key={grade}
            className="btn"
            onClick={() => handleGrade(grade)}
            style={{
              fontSize: "0.75rem",
              padding: "3px 8px",
              background: bg,
              color,
              border: `1px solid ${color}`,
            }}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

export function QuizComponent({
  quizzes,
  chapterId,
  onAttempt,
  onWorkEvent,
  onQuizSetComplete,
}: {
  quizzes: NonNullable<ContentBankEntry["quizzes"]>;
  chapterId: string;
  onAttempt: () => void;
  onWorkEvent?: (kind: LedgerWorkKind, detail?: string) => void;
  /** Fired ONCE, when every question in this set has been answered at least once — the honest
   *  "the learner finished the quiz" observation, distinct from the per-answer `quiz_graded`. A
   *  single-question set fires it on that one answer. */
  onQuizSetComplete?: () => void;
}) {
  const [currentIdx, setCurrentIdx] = useState(0);
  const [selectedOption, setSelectedOption] = useState<string | null>(null);
  const [revealed, setRevealed] = useState(false);
  // A wrong answer no longer gives the right one away, so a question can be tried again (a question locked after one
  // answer). The answer shows when it is found, or when asked for.
  const [wrongPicks, setWrongPicks] = useState<Set<string>>(new Set());
  const [firstTryRight, setFirstTryRight] = useState<boolean | null>(null);
  const [gradeLogged, setGradeLogged] = useState(false);
  // Distinct question indices graded so far. The set is complete only when this covers every
  // question — regrading the same question does not grow it, so cycling back can't finish the set.
  const [gradedIdxs, setGradedIdxs] = useState<Set<number>>(new Set());
  // Distinct questions answered. The set completes on answers, not grades: answering
  // every question correctly once left the step unadvanced, because only the unexplained recall grade counted.
  const [answeredIdxs, setAnsweredIdxs] = useState<Set<number>>(new Set());
  const setCompleteFired = useRef(false);

  const quiz = quizzes[currentIdx];
  if (!quiz) return null;

  const allOptions = [quiz.correct, ...(quiz.distractors || [])].sort((a, b) => a.localeCompare(b));

  const handleSelect = (opt: string) => {
    setSelectedOption(opt);
    if (firstTryRight === null) setFirstTryRight(opt === quiz.correct);
    if (opt === quiz.correct) {
      setRevealed(true);
    } else {
      setWrongPicks(new Set(wrongPicks).add(opt));
    }
    // The set completes on each question's first answer, right or wrong, as before: answering is the work.
    const answered = new Set(answeredIdxs).add(currentIdx);
    setAnsweredIdxs(answered);
    if (answered.size >= quizzes.length && !setCompleteFired.current) {
      setCompleteFired.current = true;
      onQuizSetComplete?.();
    }
  };

  // Moving on without a recall grade still schedules the question's review, from the answer itself (right:
  // "good", wrong: "again"). It is not recorded as a grade the learner gave, so the practice record stays honest.
  const scheduleFromAnswer = () => {
    if (firstTryRight === null || gradeLogged) return;
    // Scheduled from the first try: finding the answer on the third is not knowing it.
    logQuizAttempt(chapterId, `q_${currentIdx}`, firstTryRight ? "good" : "again", 2500);
  };

  const handleGrade = (grade: Grade) => {
    const qid = `q_${currentIdx}`;
    logQuizAttempt(chapterId, qid, grade, 2500);
    // The ledger records the grade the learner gave themselves, because the app watched them give
    // it — not a claim about how well they know the material.
    onWorkEvent?.("quiz_graded", grade);
    setGradeLogged(true);
    onAttempt();
    // A lesson step that gates on "finished the quiz" must wait for EVERY question, not the first
    // grade. Track distinct graded questions and fire the set-complete observation once the whole
    // set is covered. (Computed from a fresh set so it doesn't lag a render behind the state.)
    setGradedIdxs(new Set(gradedIdxs).add(currentIdx));
  };

  const setDone = answeredIdxs.size >= quizzes.length;
  const lastQuestion = currentIdx === quizzes.length - 1;

  return (
    <div className="quiz-container" style={{ marginBottom: "16px", minWidth: 0, overflowWrap: "anywhere" }}>
      <div
        style={{
          fontSize: "0.85rem",
          fontWeight: 600,
          color: "var(--accent-color)",
          marginBottom: "4px",
        }}
      >
        Question {currentIdx + 1} of {quizzes.length} {quiz.difficulty ? `(${quiz.difficulty})` : ""}
      </div>
      <p
        style={{
          fontSize: "0.9rem",
          color: "var(--text-primary)",
          marginBottom: "10px",
          lineHeight: "1.4",
          overflowWrap: "anywhere",
          whiteSpace: "pre-wrap",
        }}
      >
        {quiz.question}
      </p>
      <QuizOptionsList
        allOptions={allOptions}
        revealed={revealed}
        selectedOption={selectedOption}
        quizCorrect={quiz.correct}
        handleSelect={handleSelect}
        wrongPicks={wrongPicks}
      />
      {!revealed && wrongPicks.size > 0 && (
        <div style={{ marginBottom: "10px", fontSize: "0.8rem" }}>
          <QuizExplanation quiz={quiz} chosen={selectedOption} answerShown={false} />
          <span style={{ color: "var(--error-color)", fontWeight: 600 }}>✕ Not quite. </span>
          <span style={{ color: "var(--text-secondary)" }}>Try another answer, or </span>
          <button
            className="btn"
            data-qa="quiz-show-answer"
            onClick={() => setRevealed(true)}
            style={{ fontSize: "0.75rem", padding: "2px 8px" }}
          >
            show the answer
          </button>
        </div>
      )}
      {revealed && (
        <div style={{ marginBottom: "10px" }}>
          <div
            style={{
              fontSize: "0.8rem",
              color: selectedOption === quiz.correct ? "var(--success-color)" : "var(--error-color)",
              marginBottom: "8px",
              fontWeight: 600,
              whiteSpace: "pre-wrap",
            }}
          >
            {selectedOption === quiz.correct
              ? firstTryRight
                ? "✓ Correct!"
                : "✓ Correct, on another try."
              : `The answer: "${quiz.correct}"`}
          </div>

          <QuizExplanation quiz={quiz} chosen={selectedOption} />
          {!gradeLogged ? (
            <>
              <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)", marginBottom: "4px" }}>
                Optional: how well did you know this? It schedules when the question comes back for review.
              </div>
              <QuizGradeButtons handleGrade={handleGrade} />
            </>
          ) : (
            <div
              style={{
                fontSize: "0.75rem",
                color: "var(--success-color)",
                fontStyle: "italic",
              }}
            >
              ✓ Saved: it will come back for review.
            </div>
          )}
        </div>
      )}
      {setDone && lastQuestion && (revealed || wrongPicks.size > 0) && (
        <div
          data-qa="quiz-set-complete"
          style={{ fontSize: "0.85rem", color: "var(--success-color)", fontWeight: 600, margin: "6px 0" }}
        >
          ✓ Question set complete: every question answered.
        </div>
      )}
      {/* Which questions are still open: the set completes only when every one has an answer, and a learner who
          skipped one had no way to tell (2026-10-14, it looped on "Back to question 1"). */}
      {!setDone && quizzes.length > 1 && answeredIdxs.size > 0 && (
        <div data-qa="quiz-open" style={{ fontSize: "0.8rem", color: "var(--text-secondary)", margin: "6px 0" }}>
          Answered {answeredIdxs.size} of {quizzes.length}; still open:{" "}
          {quizzes
            .map((_, i) => i)
            .filter((i) => !answeredIdxs.has(i))
            .map((i) => `question ${i + 1}`)
            .join(", ")}
          .
        </div>
      )}
      {quizzes.length > 1 && (
        <button
          className="btn"
          onClick={() => {
            scheduleFromAnswer();
            setCurrentIdx(nextQuestion(currentIdx, quizzes.length, answeredIdxs).idx);
            setSelectedOption(null);
            setRevealed(false);
            setGradeLogged(false);
            setWrongPicks(new Set());
            setFirstTryRight(null);
          }}
          style={{ fontSize: "0.8rem", padding: "4px 10px" }}
        >
          {nextQuestion(currentIdx, quizzes.length, answeredIdxs).label}
        </button>
      )}
    </div>
  );
}
