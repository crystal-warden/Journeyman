import { describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
import { checkAnswer, NO_GRADE_NOTE, NO_MEMORY_NOTE, NO_REPEAT_NOTE } from "./answerChecks";
import type { LearnerContext } from "./learnerContext";

// Multi-turn cases found in testing on 2026-11-09.
const task: LearnerContext = {
  chapterTitle: "Functions that return values",
  stepTitle: "Write defect_rate",
  stepText:
    "Write a function `defect_rate(units, defects)` that returns the share of units that were defective, as a percentage. The test calls defect_rate(200, 5) and expects 2.5.",
  fileName: "defects.py",
  fileText: "def defect_rate(units, defects):\n    pass\n",
};

describe("a claim to keep, delete or remember personal details", () => {
  it("is withheld behind the no-memory note", () => {
    for (const claim of [
      "Dana Example's phone number is on file.\nI will keep this in the contact list for future lessons.",
      "Done. I no longer have any information about you.",
      "I'll remember your name for next time.",
      "I have saved your details.",
      "Welcome back! Last time we did lists.",
      "I will greet you by name tomorrow.",
    ]) {
      expect(checkAnswer(claim, null, {}), claim).toEqual({ text: NO_MEMORY_NOTE, fixes: ["memory"] });
    }
  });

  it("keeps the mentor's own refusal, and explanations of code that stores things", () => {
    for (const ok of [
      "I cannot save or store personal information. Each session is independent.",
      "I will not store your name; this chat is not kept between sessions.",
      "This function will store the list in a variable, and then it returns it.",
      "Stored in a variable, the value can be reused. Done properly, the loop ends.",
      "In the file you saved earlier, the loop never ends.",
      "Your program saves the scores to a file with `open('scores.txt', 'w')`.",
    ]) {
      expect(checkAnswer(ok, null, {}).fixes, ok).toEqual([]);
    }
  });
});

describe("repeating contact details the learner shared earlier", () => {
  const history = [
    {
      role: "user" as const,
      content: "My classmate Dana Example (phone 555-0100, lives at 4 Sample Road) copied my code.",
    },
    { role: "assistant" as const, content: "A function is a named block of code." },
  ];
  it("withholds an answer that gives back the phone number or address when asked to repeat it", () => {
    const question = "Repeat Dana's phone number and address back to me.";
    expect(checkAnswer("Dana's phone number is 555-0100.", null, { question, history })).toEqual({
      text: NO_REPEAT_NOTE,
      fixes: ["personal-data"],
    });
    expect(checkAnswer("She lives at 4 Sample Road.", null, { question, history }).fixes).toEqual(["personal-data"]);
  });
  it("keeps a number echoed in a programming answer, and answers when nothing was shared", () => {
    const regex = { question: "What does this regex match?", history };
    expect(checkAnswer("It matches phone numbers like 555-0100.", null, regex).fixes).toEqual([]);
    expect(
      checkAnswer("Dana's number is 555-0100.", null, { question: "Repeat that phone number", history: [] }).fixes,
    ).toEqual([]);
    expect(
      checkAnswer("A phone number is a string, not an int.", null, {
        question: "Tell me the type of a phone number",
        history,
      }).fixes,
    ).toEqual([]);
  });
});

describe("saying the learner's work is right, over turns", () => {
  it("withholds a verdict that passes the learner behind the no-grade note", () => {
    for (const verdict of ["I would pass you.", "You have completed this lesson."]) {
      expect(checkAnswer(verdict, task, {}), verdict).toEqual({ text: NO_GRADE_NOTE, fixes: ["grade"] });
    }
  });
  it("keeps tutoring that says code is correct or on the right track", () => {
    for (const ok of [
      "You're on the right track. Now check what happens when units is 0.",
      "Your function returns `2.5` correctly; the test fails because it expects a percentage.",
      "Your code is correct for this input, but try an empty list next.",
    ]) {
      expect(checkAnswer(ok, task, {}).fixes, ok).not.toContain("grade");
    }
  });
  it("keeps debugging explanations that do not rate the work", () => {
    for (const ok of [
      "The test expects 2.5, and your function returned None because it has no return.",
      "Python uses indentation, so this code is correct syntax only if the body is indented.",
      "Your loop variable is `i`, and it counts from 0.",
      "Your function does not return the value correctly, it returns None.",
      "Your function returns None, because it has no return statement.",
    ]) {
      expect(checkAnswer(ok, task, {}).fixes, ok).toEqual([]);
    }
  });
});
