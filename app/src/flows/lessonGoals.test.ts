import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain .mjs helper, typed only where consumed
import { goalProblems } from "../../scripts/lib/lessonGoals.mjs";
import { extractGoals } from "../features/help/hints";

const lesson = (brief: string, write = "Write it.") =>
  `---\nname: x\nstart: brief\n---\n\n## brief\n\n**Total the week.**\n\n${brief}\n\n-> write: on event python_test_failed\n\n## write\n\n${write}\n`;

describe("a lesson's goals", () => {
  const goals = "**By the end.**\n- You can say what a resolver is.\n- Each night is read once.";

  it("are a list after `**By the end.**` in the brief, lifted out of the step's text", () => {
    const { text, goals: list } = extractGoals(`The desk reads nights.\n\n${goals}\n\nRun \`python -m unittest\`.`);
    expect(list).toEqual(["You can say what a resolver is.", "Each night is read once."]);
    expect(text).toBe("The desk reads nights.\n\nRun `python -m unittest`.");
    // A lesson without them is unchanged.
    expect(extractGoals("Run it.")).toEqual({ text: "Run it.", goals: [] });
  });

  it("validate when written so, and a lesson without them has nothing to check", () => {
    expect(goalProblems(lesson(goals), "brief")).toEqual([]);
    expect(goalProblems(lesson("Nothing stated."), "brief")).toEqual([]);
  });

  it("are refused as stray text: no list, not their own paragraph, outside the brief, or twice", () => {
    expect(goalProblems(lesson("**By the end.**\n\nYou can say what a resolver is."), "brief").join()).toMatch(
      /followed directly by a bullet list/,
    );
    expect(goalProblems(lesson("**By the end.** you can say what a resolver is.\n- one"), "brief").join()).toMatch(
      /paragraph of its own/,
    );
    expect(goalProblems(lesson("Nothing.", goals), "brief").join()).toMatch(/\[write\] has "\*\*By the end\.\*\*"/);
    expect(goalProblems(lesson(goals, goals), "brief").join()).toMatch(/appears 2 times/);
  });
});
