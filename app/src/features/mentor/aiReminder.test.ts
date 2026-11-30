import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
import { AI_REMINDER_INTERVAL_MS, withAnswer } from "./useMentor";
import { recentTurns } from "./learnerContext";
import type { ChatMessage } from "../../types";

const MINUTE = 60 * 1000;
const welcome = (): ChatMessage => ({
  id: "m-init-1",
  sender: "mentor",
  text: "I am an AI",
  timestamp: "",
  sentAt: Date.now(),
});
const answer = (n: number): ChatMessage => ({
  id: `m-a${n}`,
  sender: "mentor",
  text: `answer ${n}`,
  timestamp: "",
  sentAt: Date.now(),
});
const reminders = (msgs: ChatMessage[]) => msgs.filter((m) => m.id.startsWith("m-reminder"));

/** The periodic AI re-notice: one line before an answer once an hour has passed since the last notice. */
describe("the hourly AI reminder", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-08T10:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("is not shown before 60 minutes, is shown once after, and the hour starts again", () => {
    let chat = [welcome()];
    vi.advanceTimersByTime(AI_REMINDER_INTERVAL_MS - MINUTE);
    chat = withAnswer(chat, answer(1));
    expect(reminders(chat)).toHaveLength(0);

    // Past the hour since the welcome: the reminder comes first, then the answer.
    vi.advanceTimersByTime(2 * MINUTE);
    chat = withAnswer(chat, answer(2));
    expect(reminders(chat)).toHaveLength(1);
    expect(chat.at(-2)!.text).toBe("Reminder: I am an AI, not a person, and I can be wrong.");
    expect(chat.at(-1)!.text).toBe("answer 2");

    // The timer reset: an answer 59 minutes later brings none, and one 60 minutes after the reminder brings another.
    vi.advanceTimersByTime(AI_REMINDER_INTERVAL_MS - MINUTE);
    chat = withAnswer(chat, answer(3));
    expect(reminders(chat)).toHaveLength(1);
    vi.advanceTimersByTime(MINUTE);
    chat = withAnswer(chat, answer(4));
    expect(reminders(chat)).toHaveLength(2);
  });

  it("is a notice, never sent back to the model as conversation", () => {
    let chat = [welcome()];
    vi.advanceTimersByTime(AI_REMINDER_INTERVAL_MS + MINUTE);
    chat = withAnswer(chat, answer(1));
    const turns = recentTurns(chat, 10);
    expect(turns.map((t) => t.content)).toEqual(["answer 1"]);
    expect(turns.some((t) => t.content.startsWith("Reminder"))).toBe(false);
  });
});
