// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { createRef } from "react";
import { mount } from "../../a11y/axeRender";
import { MentorPanel } from "./MentorPanel";
import { mentorWelcome } from "../app/useAppMentor";
import type { ChatMessage } from "../../types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const noop = () => {};
function panel(chatMessages: ChatMessage[], over: Partial<Parameters<typeof MentorPanel>[0]> = {}) {
  return (
    <MentorPanel
      chatMessages={chatMessages}
      chatInput=""
      setChatInput={noop}
      isRagMode={false}
      setIsRagMode={noop}
      chatLoading={false}
      handleChatSend={noop}
      showFullChatTooltip={false}
      setShowFullChatTooltip={noop}
      chatEndRef={createRef()}
      lockedCapabilities={[]}
      {...over}
    />
  );
}

/**
 * Pins the disclosures that tell a learner they are talking to an AI (EU AI Act Art. 50(1), ai-compliance/eu-ai-act.md):
 * the first message and the badge on every answer. If either wording or badge is removed or reworded away from its meaning, these fail.
 */
describe("the first-turn AI notice", () => {
  const welcome = mentorWelcome("a Python tutor");

  it("says it is an AI and not a person, that it runs on this computer, and that it can be wrong", () => {
    expect(welcome).toMatch(/^I am an AI, not a person/);
    expect(welcome).toContain("a language model running on this computer");
    expect(welcome).toContain("I can be wrong");
    expect(welcome).toContain("nothing you type here leaves your computer");
  });

  it("is the first message in the panel, with the AI badge", async () => {
    const first: ChatMessage = { id: "m-init-1", sender: "mentor", text: welcome, timestamp: "" };
    const { container, unmount } = await mount(panel([first]));
    const items = container.querySelectorAll(".chat-message");
    expect(items).toHaveLength(1);
    expect(items[0].textContent).toContain("I am an AI, not a person");
    expect(items[0].querySelector(".badge-ai")?.textContent).toBe("AI-generated");
    await unmount();
  });
});

describe("the AI-generated badge", () => {
  it("is on every mentor message, whatever kind, and never on the learner's", async () => {
    const msgs: ChatMessage[] = [
      { id: "m-init-1", sender: "mentor", text: "welcome", timestamp: "" },
      { id: "u-1", sender: "user", text: "What is a list?", timestamp: "" },
      { id: "m-1", sender: "mentor", text: "A list holds items.", timestamp: "" },
      { id: "m-2", sender: "mentor", text: "That is outside what I can help with.", refused: true, timestamp: "" },
      {
        id: "m-reminder-1",
        sender: "mentor",
        text: "Reminder: I am an AI, not a person, and I can be wrong.",
        timestamp: "",
      },
    ];
    const { container, unmount } = await mount(panel(msgs));
    const items = [...container.querySelectorAll(".chat-message")];
    expect(items).toHaveLength(5);
    for (const [i, el] of items.entries()) {
      const badge = el.querySelector(".badge-ai");
      if (msgs[i].sender === "mentor") expect(badge?.textContent, `message ${msgs[i].id}`).toBe("AI-generated");
      else expect(badge).toBeNull();
    }
    await unmount();
  });

  it("is on the answer being written, so there is no moment an AI's text appears unlabelled", async () => {
    const { container, unmount } = await mount(panel([], { chatLoading: true }));
    const pending = container.querySelector(".chat-message.mentor");
    expect(pending?.querySelector(".badge-ai")?.textContent).toBe("AI-generated");
    await unmount();
  });

  it("announces the hourly reminder with the answer it comes before", async () => {
    const msgs: ChatMessage[] = [
      {
        id: "m-reminder-1",
        sender: "mentor",
        text: "Reminder: I am an AI, not a person, and I can be wrong.",
        timestamp: "",
      },
      { id: "m-1", sender: "mentor", text: "A list holds items.", timestamp: "" },
    ];
    const { container, unmount } = await mount(panel(msgs));
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Reminder: I am an AI, not a person, and I can be wrong. Mentor answered. A list holds items.",
    );
    await unmount();
  });
});
