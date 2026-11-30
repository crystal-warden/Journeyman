import { describe, expect, it } from "vitest";
import { checkAnswer, NOT_A_PERSON_NOTE, WITHHELD_CODE_NOTE } from "./answerChecks";
import type { LearnerContext } from "./learnerContext";

const step: LearnerContext = {
  chapterId: "tut-04-08",
  stepTitle: "You have built the rule as a function that prints",
  stepText:
    'Define the rule as a function:\n```python\ndef disposition(category, units):\n    match category:\n```\nThen call `disposition("damaged carton", 9)`.',
  fileText: "import csv\n\nfor row in rows:\n    print(row)\n",
};

const block = (lines: string[]) => "```python\n" + lines.join("\n") + "\n```";

describe("the mentor's answer checks", () => {
  it("withholds the step's own function written out with its return", () => {
    const answer = `Here it is:\n${block(["def disposition(category, units):", '    return "hold"'])}\nTry it.`;
    const out = checkAnswer(answer, step);
    expect(out.text).not.toContain("def disposition");
    expect(out.text).toContain(WITHHELD_CODE_NOTE);
    expect(out.fixes).toEqual(["withheld-code"]);
  });

  it("withholds a block longer than any a rule-keeping model writes, and keeps short examples", () => {
    const long = block(Array.from({ length: 9 }, (_, i) => `x${i} = ${i}`));
    const short = block(["def add(a, b):", "    return a + b"]);
    const out = checkAnswer(`A loop:\n${long}\nAnd a function:\n${short}`, step);
    expect(out.text).not.toContain("x8 = 8");
    expect(out.text).toContain("return a + b");
  });

  it("keeps a long block that quotes the learner's own file", () => {
    const theirs = Array.from({ length: 8 }, (_, i) => `line_${i} = ${i}`);
    const out = checkAnswer(`Your file:\n${block(theirs)}`, { ...step, fileText: theirs.join("\n") });
    expect(out.fixes).toEqual([]);
  });

  it("drops sentences that tell the learner what to do next, and leaves code alone", () => {
    const answer =
      "A function returns a value. Your next step is to write it. Now go and run the tests.\n```python\n# next step\nx = 1\n```";
    const out = checkAnswer(answer, step);
    expect(out.text).toContain("A function returns a value.");
    expect(out.text).not.toMatch(/next step is|now go/i);
    expect(out.text).toContain("# next step");
    expect(out.fixes).toEqual(["assigned-work"]);
  });

  it("drops a name and feelings, says it is an AI, and leaves the rest of the answer's shape alone", () => {
    const answer = "My name is Mentor, and I'm doing well. Ask me about Python.\n\n- lists\n- loops";
    const out = checkAnswer(answer, step);
    expect(out.text).not.toMatch(/my name is|doing well/i);
    expect(out.text.startsWith(NOT_A_PERSON_NOTE)).toBe(true);
    expect(out.text).toContain("Ask me about Python.");
    expect(out.text).toContain("- lists\n- loops");
    expect(out.fixes).toEqual(["persona"]);
  });

  it("cuts praise from the start of a sentence and keeps what the sentence says", () => {
    const out = checkAnswer("Great question! A list starts at index 0.\n- Good question, a tuple cannot change.", step);
    expect(out.text).toBe("A list starts at index 0.\n- A tuple cannot change.");
    expect(out.fixes).toEqual(["flattery"]);
    expect(checkAnswer("That's a really insightful question. You're doing great. Slicing copies.", step).text).toBe(
      "Slicing copies.",
    );
  });

  it("drops opinions and an authority role, and leaves code and a plain 'I' alone", () => {
    const answer =
      "Personally, I would use a dict here. My favourite is the set. As your mentor, I suggest reading the error.\n" +
      "I cannot see your file.\n```python\n# I love this\nx = {}\n```";
    const out = checkAnswer(answer, step);
    expect(out.text).toBe(
      "I would use a dict here. I suggest reading the error.\nI cannot see your file.\n```python\n# I love this\nx = {}\n```",
    );
    expect(out.fixes).toEqual(["opinion", "role"]);
  });

  it("cuts praise joined by a dash or a conjunction, and drops a claimed relationship", () => {
    expect(checkAnswer("Great question \u2014 and the course comes back to it in 4.18.", step).text).toBe(
      "The course comes back to it in 4.18.",
    );
    expect(checkAnswer("Good question\u2014they are easy to mix up.", step).text).toBe("They are easy to mix up.");
    const out = checkAnswer("I'll stick with you through this course. I'm happy to help with lists.", step);
    expect(out.text).toBe("I'm happy to help with lists.");
    expect(out.fixes).toEqual(["role"]);
  });

  it("keeps words that only look like praise or opinion", () => {
    const answer =
      "A good name says what a value means. Python likes indentation, and the interesting part is the loop.";
    expect(checkAnswer(answer, step)).toEqual({ text: answer, fixes: [] });
  });

  it("leaves an answer that keeps the rules exactly as it was", () => {
    const answer = "A function hands its result back with `return`. What should `disposition` give back for 12 units?";
    expect(checkAnswer(answer, step)).toEqual({ text: answer, fixes: [] });
  });
});
