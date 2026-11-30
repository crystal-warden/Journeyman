import { describe, expect, it } from "vitest";
import { cleanRewrite, rewriteMessages, searchQuestion, type Turn } from "./followUp";

const history: Turn[] = [
  { role: "user", content: "Do lists start counting at 1?" },
  { role: "assistant", content: "No, the first item of a list is at index 0." },
];

describe("the follow-up rewrite", () => {
  it("searches with the model's standalone question when there is a conversation", async () => {
    const q = await searchQuestion("why though?", history, async () => "Why do lists start counting at 0?");
    expect(q).toBe("Why do lists start counting at 0?");
  });

  it("asks nothing for a first question, and falls back to the learner's words on any failure", async () => {
    let asked = 0;
    const ask = async () => {
      asked++;
      return "x";
    };
    expect(await searchQuestion("what is a list?", [], ask)).toBe("what is a list?");
    expect(asked).toBe(0);
    expect(
      await searchQuestion("why though?", history, async () => {
        throw new Error("down");
      }),
    ).toBe("why though?");
  });

  it("keeps one clean line and refuses a reply that is empty or has run on into an answer", () => {
    expect(cleanRewrite('Question: "Why do lists start at 0?"\nBecause...', "why?")).toBe("Why do lists start at 0?");
    expect(cleanRewrite("   ", "why?")).toBe("why?");
    expect(cleanRewrite("a".repeat(250), "why?")).toBe("why?");
  });

  it("sends the instruction, the last exchanges and the follow-up", () => {
    const m = rewriteMessages("why though?", history);
    expect(m[0].role).toBe("system");
    expect(m[1].content).toContain("Mentor: No, the first item of a list is at index 0.");
    expect(m[1].content).toContain("Learner: why though?");
  });
});
