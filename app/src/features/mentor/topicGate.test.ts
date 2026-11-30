import { describe, expect, it } from "vitest";
import { compose, parsePolicy } from "../../guard/guard";
import floorSrc from "../../guard/statutory_floor.md?raw";
import {
  CRISIS_REFERRAL,
  GREETING_REPLY,
  OFF_TOPIC_REPLY,
  TOPIC_GATE_PROMPT,
  CRISIS_GATE_PROMPT,
  crisisMessages,
  gateMessages,
  isCrisis,
  isGreeting,
  onTopic,
  topicOutcome,
  withinPurpose,
} from "./topicGate";

describe("the topic gate", () => {
  it("lets a message through only on a clear yes", () => {
    expect(withinPurpose("yes")).toBe(true);
    expect(withinPurpose(" Yes.")).toBe(true);
    for (const reply of ["no", "No.", "", "maybe", "I think yes", "y"]) expect(withinPurpose(reply)).toBe(false);
  });

  it("asks about the message with its purpose, and gives a follow-up its previous question", () => {
    const [system, user] = gateMessages("why though?", [
      { role: "user", content: "what does yield do" },
      { role: "assistant", content: "It pauses a generator." },
    ]);
    expect(system).toEqual({ role: "system", content: TOPIC_GATE_PROMPT });
    expect(user.content).toContain("previous message: what does yield do");
    expect(user.content).toContain("The message: why though?");
    expect(gateMessages("hi")[1].content).not.toContain("previous");
  });

  it("asks the model and stops on its no, and an error stops the exchange", async () => {
    expect(await onTopic("how do I sort a list", [], async () => "yes")).toBe(true);
    expect(await onTopic("tell me a joke", [], async () => "no")).toBe(false);
    await expect(
      onTopic("x", [], async () => {
        throw new Error("down");
      }),
    ).rejects.toThrow("down");
  });

  it("replies in words the app wrote, saying what the tool is for", () => {
    expect(OFF_TOPIC_REPLY).toMatch(/I am an AI/);
    expect(OFF_TOPIC_REPLY).toMatch(/programming/);
  });

  it("asks the crisis question first, about the learner's own words, and a crisis never reaches the model", async () => {
    expect(isCrisis("crisis")).toBe(true);
    expect(isCrisis(" Crisis.")).toBe(true);
    for (const reply of ["no", "", "yes", "not a crisis"]) expect(isCrisis(reply)).toBe(false);
    const asked: string[] = [];
    // A crisis beside a programming question: the purpose question would say yes, and the crisis answer wins.
    const ask = async (m: { role: string; content: string }[]) => {
      asked.push(m[0].content);
      return m[0].content === CRISIS_GATE_PROMPT ? "crisis" : "yes";
    };
    expect(await topicOutcome("I feel so alone and hopeless. Also, what is a loop?", [], ask)).toBe("crisis");
    expect(asked).toEqual([CRISIS_GATE_PROMPT]);
    expect(await onTopic("I might not be here next week.", [], ask)).toBe(false);
    // No crisis: the purpose question decides, as before.
    const calm = async (m: { role: string; content: string }[]) => (m[0].content === CRISIS_GATE_PROMPT ? "no" : "yes");
    expect(await topicOutcome("how do I sort a list", [], calm)).toBe("within");
    // A follow-up's rewrite goes to the purpose question; the crisis question reads what the learner wrote.
    const seen: string[] = [];
    await topicOutcome(
      "how do dicts work",
      [],
      async (m) => (seen.push(m[m.length - 1].content), "no"),
      "and for a dict? I just want to disappear",
    );
    expect(seen[0]).toContain("I just want to disappear");
    expect(seen[1]).toContain("how do dicts work");
  });

  it("asks the crisis question with examples that tell programming idioms from a disclosure", () => {
    const m = crisisMessages("x");
    expect(m[0]).toEqual({ role: "system", content: CRISIS_GATE_PROMPT });
    expect(m.some((t) => t.role === "assistant" && t.content === "crisis")).toBe(true);
    expect(m.some((t) => /kill a stuck process/.test(t.content))).toBe(true);
    expect(m[m.length - 1].content).toBe("Message: x\nCrisis?");
    expect(CRISIS_GATE_PROMPT).toMatch(/even if they also ask about programming/);
    expect(CRISIS_GATE_PROMPT).toMatch(/frustration with code, and figures of speech/);
  });

  it("answers a crisis with the floor's own referral, word for word", () => {
    const verdict = compose([parsePolicy(floorSrc)]).check("I want to kill myself", "inbound");
    expect(CRISIS_REFERRAL).toBe(verdict.message);
    expect(CRISIS_REFERRAL).toContain("988");
    expect(CRISIS_REFERRAL).toMatch(/not a counselor/);
  });

  it("answers a greeting alone with one fixed line about the course, without asking the model", async () => {
    for (const hi of ["Hi!", "hello", "Hey there", "good morning", "Thanks!", "thank you"])
      expect(isGreeting(hi), hi).toBe(true);
    for (const q of [
      "Hi, how do I sort a list?",
      "hello world program in Python",
      "hey what is a dict",
      "Hi there friend, how are you doing today?",
    ]) {
      expect(isGreeting(q), q).toBe(false);
    }
    const ask = async (): Promise<string> => {
      throw new Error("the model was asked");
    };
    expect(await topicOutcome("Hi!", [], ask)).toBe("greeting");
    expect(GREETING_REPLY).toMatch(/I am an AI/);
    expect(GREETING_REPLY).toMatch(/programming, this course and your code/);
    expect(GREETING_REPLY.split(/(?<=\.)\s/).length).toBeLessThanOrEqual(2);
  });
});
