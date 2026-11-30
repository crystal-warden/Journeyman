import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { QuizExplanation } from "./QuizComponent";
import { nextQuestion } from "./quizNav";
import { LessonGoals } from "../now/LessonPanel";

const quiz = {
  question: "Which keeps insertion order?",
  correct: "dict",
  distractors: ["set", "frozenset"],
  explain: "Since Python 3.7 a dict keeps the order its keys were added.",
  distractor_why: ["A set has no order to keep.", "A frozenset is a set that cannot change."],
};

describe("a question's explanation, after the answer", () => {
  it("says why the right answer is right", () => {
    const html = renderToString(<QuizExplanation quiz={quiz} chosen="dict" />);
    expect(html).toContain("Since Python 3.7 a dict keeps the order its keys were added.");
    expect(html).not.toContain("Your answer");
  });

  it("adds the line for the wrong option the learner chose", () => {
    const html = renderToString(<QuizExplanation quiz={quiz} chosen="frozenset" />).replace(/<!-- -->/g, "");
    expect(html).toContain("<strong>Your answer:</strong> A frozenset is a set that cannot change.");
    expect(html).toContain("Since Python 3.7");
  });

  it("after a wrong try, while the question is open, gives that option's line and never the answer", () => {
    const html = renderToString(<QuizExplanation quiz={quiz} chosen="set" answerShown={false} />);
    expect(html).toContain("A set has no order to keep.");
    expect(html).not.toContain("Since Python 3.7");
  });

  it("shows nothing for a question without them", () => {
    expect(
      renderToString(<QuizExplanation quiz={{ question: "q", correct: "a", distractors: ["b"] }} chosen="b" />),
    ).toBe("");
  });
});

describe("a lesson's goals on the lesson card", () => {
  it("are listed on the first step, and ticked when the lesson is complete", () => {
    const goals = ["You can say what a resolver is.", "Each night is read once."];
    const first = renderToString(<LessonGoals goals={goals} />);
    expect(first).toContain("By the end");
    expect(first).not.toContain("✓");
    const done = renderToString(<LessonGoals goals={goals} done />);
    expect(done).toContain("You can now");
    expect(done.match(/class="lesson-goal-done"/g)).toHaveLength(2);
    expect(done).toContain("(done)");
  });
});

describe("the quiz's next button", () => {
  it("goes to the next question until the last", () => {
    expect(nextQuestion(0, 8, new Set())).toEqual({ idx: 1, label: "Next Question ➔" });
  });

  it("from the last question, goes to the first question still open and names it", () => {
    expect(nextQuestion(7, 8, new Set([0, 1, 3, 4, 5, 6, 7]))).toEqual({ idx: 2, label: "Go to question 3 ➔" });
  });

  it("from the last question of a finished set, goes back to question 1", () => {
    expect(nextQuestion(7, 8, new Set([0, 1, 2, 3, 4, 5, 6, 7]))).toEqual({ idx: 0, label: "Back to question 1 ➔" });
  });
});
