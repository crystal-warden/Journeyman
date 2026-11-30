import { useState } from "react";
import type { ContentBankEntry } from "../../types";
import { SpeakableCode } from "../editor/SpeakableCode";
import { useCodeLanguage } from "../../a11y/codeLanguageContext";

function ExerciseHintBox({ hints, hintStep }: { hints: string[]; hintStep: number }) {
  if (hints.length === 0 || hintStep <= 0) return null;
  return (
    <div
      style={{
        background: "var(--accent-bg)",
        borderLeft: "3px solid var(--accent-color)",
        padding: "8px 12px",
        borderRadius: "4px",
        marginBottom: "8px",
        fontSize: "0.82rem",
        color: "var(--text-primary)",
      }}
    >
      💡 <strong>Hint {hintStep}:</strong> {hints[Math.min(hintStep - 1, hints.length - 1)]}
    </div>
  );
}

function ExerciseSolutionBox({ showSolution, solution }: { showSolution: boolean; solution?: string }) {
  const language = useCodeLanguage();
  if (!showSolution || !solution) return null;
  return (
    <div style={{ marginBottom: "8px" }}>
      <div
        style={{
          fontSize: "0.78rem",
          color: "var(--text-secondary)",
          marginBottom: "2px",
        }}
      >
        Reference Solution:
      </div>
      <SpeakableCode
        code={solution}
        language={language}
        style={{
          background: "var(--bg-main)",
          padding: "8px",
          borderRadius: "4px",
          fontSize: "0.8rem",
          overflowX: "auto",
        }}
      />
    </div>
  );
}

function ExerciseButtons({
  hints,
  hintStep,
  showSolution,
  exerciseCount,
  onNextHint,
  onToggleSolution,
  onNextExercise,
}: {
  hints?: string[];
  hintStep: number;
  showSolution: boolean;
  exerciseCount: number;
  onNextHint: () => void;
  onToggleSolution: () => void;
  onNextExercise: () => void;
}) {
  return (
    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
      {hints && hints.length > 0 && hintStep < hints.length && (
        <button className="btn" onClick={onNextHint} style={{ fontSize: "0.78rem", padding: "4px 8px" }}>
          💡 Reveal Hint ({hintStep + 1}/{hints.length})
        </button>
      )}
      <button className="btn" onClick={onToggleSolution} style={{ fontSize: "0.78rem", padding: "4px 8px" }}>
        {showSolution ? "Hide Solution" : "🔍 View Reference Solution"}
      </button>
      {exerciseCount > 1 && (
        <button className="btn" onClick={onNextExercise} style={{ fontSize: "0.78rem", padding: "4px 8px" }}>
          Next Exercise ➔
        </button>
      )}
    </div>
  );
}

export function ExerciseComponent({
  exercises,
  hints,
}: {
  exercises: NonNullable<ContentBankEntry["exercises"]>;
  hints?: string[];
}) {
  const [exIdx, setExIdx] = useState(0);
  const [hintStep, setHintStep] = useState(0);
  const [showSolution, setShowSolution] = useState(false);

  const ex = exercises[exIdx];
  if (!ex) return null;

  return (
    <div
      className="exercise-container"
      style={{
        borderTop: "1px solid var(--border-color)",
        paddingTop: "12px",
      }}
    >
      <div
        style={{
          fontSize: "0.85rem",
          fontWeight: 600,
          color: "var(--accent-color)",
          marginBottom: "4px",
        }}
      >
        🛠️ Hands-On Exercise ({exIdx + 1} of {exercises.length})
      </div>
      <p
        style={{
          fontSize: "0.88rem",
          color: "var(--text-primary)",
          marginBottom: "6px",
          fontWeight: 600,
        }}
      >
        {ex.prompt}
      </p>
      {ex.expected_outcome && (
        <div
          style={{
            fontSize: "0.8rem",
            color: "var(--text-secondary)",
            marginBottom: "8px",
            fontStyle: "italic",
          }}
        >
          Expected outcome: {ex.expected_outcome}
        </div>
      )}

      <ExerciseHintBox hints={hints || []} hintStep={hintStep} />
      <ExerciseSolutionBox showSolution={showSolution} solution={ex.reference_solution} />
      <ExerciseButtons
        hints={hints}
        hintStep={hintStep}
        showSolution={showSolution}
        exerciseCount={exercises.length}
        onNextHint={() => setHintStep((prev) => prev + 1)}
        onToggleSolution={() => setShowSolution((prev) => !prev)}
        onNextExercise={() => {
          setExIdx((prev) => (prev + 1) % exercises.length);
          setHintStep(0);
          setShowSolution(false);
        }}
      />
    </div>
  );
}
