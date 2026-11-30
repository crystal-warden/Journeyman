import { useState } from "react";
import type { ContentBankEntry } from "../../types";
import { logQuizAttempt } from "../../utils/timeSeriesPacing";
import type { Grade } from "../../utils/srs";

function FlashcardCardView({
  isFlipped,
  frontText,
  backText,
  onClick,
}: {
  isFlipped: boolean;
  frontText: string;
  backText: string;
  onClick: () => void;
}) {
  return (
    <div
      onClick={onClick}
      style={{
        minHeight: "130px",
        background: "var(--bg-main)",
        border: isFlipped ? "1px solid var(--accent-color)" : "1px solid var(--border-color)",
        borderRadius: "8px",
        padding: "16px",
        display: "flex",
        flexDirection: "column",
        justifyContent: "center",
        alignItems: "center",
        textAlign: "center",
        cursor: "pointer",
        transition: "all 0.2s ease",
        marginBottom: "12px",
      }}
      aria-label="Click to flip flashcard"
    >
      {!isFlipped ? (
        <div>
          <div
            style={{
              fontSize: "1.05rem",
              fontWeight: 700,
              color: "var(--text-primary)",
              marginBottom: "6px",
            }}
          >
            {frontText}
          </div>
          <div style={{ fontSize: "0.75rem", color: "var(--text-secondary)" }}>(Click or tap to reveal answer 🔄)</div>
        </div>
      ) : (
        <div>
          <div
            style={{
              fontSize: "0.92rem",
              color: "var(--text-primary)",
              lineHeight: "1.4",
              marginBottom: "6px",
            }}
          >
            {backText}
          </div>
          <div style={{ fontSize: "0.75rem", color: "var(--accent-color)" }}>✓ Answer Revealed</div>
        </div>
      )}
    </div>
  );
}

function FlashcardGradeSection({
  gradeLogged,
  handleGrade,
}: {
  gradeLogged: boolean;
  handleGrade: (grade: Grade) => void;
}) {
  return (
    <div style={{ marginBottom: "12px" }}>
      {!gradeLogged ? (
        <div>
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
            <button
              className="btn"
              onClick={() => handleGrade("again")}
              style={{
                fontSize: "0.75rem",
                padding: "3px 8px",
                background: "var(--error-bg)",
                color: "var(--error-color)",
                border: "1px solid var(--error-color)",
              }}
            >
              Again
            </button>
            <button
              className="btn"
              onClick={() => handleGrade("hard")}
              style={{
                fontSize: "0.75rem",
                padding: "3px 8px",
                background: "var(--warning-bg)",
                color: "var(--warning-color)",
                border: "1px solid var(--warning-color)",
              }}
            >
              Hard
            </button>
            <button
              className="btn"
              onClick={() => handleGrade("good")}
              style={{
                fontSize: "0.75rem",
                padding: "3px 8px",
                background: "var(--accent-bg)",
                color: "var(--accent-color)",
                border: "1px solid var(--accent-color)",
              }}
            >
              Good
            </button>
            <button
              className="btn"
              onClick={() => handleGrade("easy")}
              style={{
                fontSize: "0.75rem",
                padding: "3px 8px",
                background: "var(--success-bg)",
                color: "var(--success-color)",
                border: "1px solid var(--success-color)",
              }}
            >
              Easy
            </button>
          </div>
        </div>
      ) : (
        <div
          style={{
            fontSize: "0.75rem",
            color: "var(--success-color)",
            fontStyle: "italic",
          }}
        >
          ✓ Recall rating logged!
        </div>
      )}
    </div>
  );
}

export function FlashcardsComponent({
  flashcards,
  chapterId,
  onAttempt,
}: {
  flashcards: NonNullable<ContentBankEntry["flashcards"]>;
  chapterId: string;
  onAttempt: () => void;
}) {
  const [cardIdx, setCardIdx] = useState(0);
  const [isFlipped, setIsFlipped] = useState(false);
  const [gradeLogged, setGradeLogged] = useState(false);

  const card = flashcards[cardIdx];
  if (!card) return null;

  const frontText = card.front || card.term || "Concept Term";
  const backText = card.back || card.definition || "Explanation";
  const facet = card.facet_type || "Definition";

  const handleGrade = (grade: Grade) => {
    logQuizAttempt(chapterId, `fc_${cardIdx}`, grade, 2000);
    setGradeLogged(true);
    onAttempt();
  };

  return (
    <div className="flashcard-container" style={{ marginBottom: "16px" }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "8px",
        }}
      >
        <span
          style={{
            fontSize: "0.85rem",
            fontWeight: 600,
            color: "var(--accent-color)",
          }}
        >
          🎴 Flashcard {cardIdx + 1} of {flashcards.length}
        </span>
        <span
          style={{
            fontSize: "0.72rem",
            background: "var(--tag-bg)",
            color: "var(--tag-color)",
            padding: "2px 8px",
            borderRadius: "4px",
            fontWeight: 600,
          }}
        >
          {facet}
        </span>
      </div>

      <FlashcardCardView
        isFlipped={isFlipped}
        frontText={frontText}
        backText={backText}
        onClick={() => {
          setIsFlipped((prev) => !prev);
          setGradeLogged(false);
        }}
      />

      {isFlipped && <FlashcardGradeSection gradeLogged={gradeLogged} handleGrade={handleGrade} />}

      <div style={{ display: "flex", gap: "8px" }}>
        <button
          className="btn"
          disabled={cardIdx === 0}
          onClick={() => {
            setCardIdx((i) => i - 1);
            setIsFlipped(false);
            setGradeLogged(false);
          }}
          style={{ fontSize: "0.78rem", padding: "4px 8px" }}
        >
          ← Prev Card
        </button>
        <button
          className="btn"
          onClick={() => {
            setIsFlipped((prev) => !prev);
            setGradeLogged(false);
          }}
          style={{ fontSize: "0.78rem", padding: "4px 8px" }}
        >
          🔄 Flip Card
        </button>
        <button
          className="btn"
          disabled={cardIdx === flashcards.length - 1}
          onClick={() => {
            setCardIdx((i) => i + 1);
            setIsFlipped(false);
            setGradeLogged(false);
          }}
          style={{ fontSize: "0.78rem", padding: "4px 8px" }}
        >
          Next Card →
        </button>
      </div>
    </div>
  );
}
