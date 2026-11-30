import { describe, expect, it } from "vitest";
import { splitStory } from "./storyMode";

describe("splitStory", () => {
  it("separates the story from the task at **This lesson.**", () => {
    const text =
      "Xander needs a scorecard he can trust.\n\n**This lesson.** You write `worst`. The pack supplies the test.";
    expect(splitStory(text)).toEqual({
      story: "Xander needs a scorecard he can trust.",
      task: "**This lesson.** You write `worst`. The pack supplies the test.",
    });
  });

  it("leaves a step without the marker whole, as task (later steps have no story to fold)", () => {
    expect(splitStory("Run `cargo test`.")).toEqual({ story: "", task: "Run `cargo test`." });
  });

  it("does not fold an empty story when the step starts with the task", () => {
    const text = "**This lesson.** You write `run`.";
    expect(splitStory(text)).toEqual({ story: "", task: text });
  });
});
