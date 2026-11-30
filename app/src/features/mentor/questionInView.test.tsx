// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { createRef } from "react";
import { mount } from "../../a11y/axeRender";
import { MentorPanel } from "./MentorPanel";
import cssRaw from "../../index.css?raw";
import type { ChatMessage } from "../../types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const noop = () => {};
const messages = [
  { id: "u1", sender: "user", text: "What is a default value?" },
  { id: "m1", sender: "mentor", text: "A long answer." },
] as ChatMessage[];

describe("the mentor list keeps the learner's question in view", () => {
  it("scrolls the latest question to the top of the list when a message arrives", async () => {
    const seen: string[] = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, arg?: boolean | ScrollIntoViewOptions) {
      seen.push(`${this.className}|${typeof arg === "object" ? arg.block : arg}`);
    };
    const { unmount } = await mount(
      <MentorPanel
        chatMessages={messages}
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
      />,
    );
    Element.prototype.scrollIntoView = original;
    await unmount();
    expect(seen).toEqual(["chat-message user|start"]);
  });

  it("leaves room above the question bubble", () => {
    expect(cssRaw).toMatch(/\.chat-message\.user \{[^}]*scroll-margin-top: 16px/);
  });
});

describe("the Stuck? reading list", () => {
  it("left-aligns a wrapped link so its second line does not drift from the bullet", () => {
    expect(cssRaw).toMatch(/\.stuck-list \.lesson-panel-link \{[^}]*text-align: left/);
  });
});
