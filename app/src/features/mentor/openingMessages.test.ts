import { describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import type { ChatMessage } from "../../types";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// A bare window, as terminalTabs.test.ts sets: React's root and the hook's listeners need one, not a full DOM.
const win = {
  __TAURI_INTERNALS__: {},
  HTMLElement: class {},
  HTMLIFrameElement: class {},
  addEventListener: () => {},
  removeEventListener: () => {},
};
(globalThis as unknown as { window: unknown }).window = win;
if (typeof globalThis.HTMLElement === "undefined")
  globalThis.HTMLElement = win.HTMLElement as unknown as typeof HTMLElement;
if (typeof globalThis.HTMLIFrameElement === "undefined") {
  globalThis.HTMLIFrameElement = win.HTMLIFrameElement as unknown as typeof HTMLIFrameElement;
}
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), convertFileSrc: (p: string) => p }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
import { useMentor } from "./useMentor";

const welcome = (noun: string): ChatMessage => ({
  id: "m-init-1",
  sender: "mentor",
  text: `acting as ${noun}`,
  timestamp: "",
});
const notice: ChatMessage = {
  id: "m-init-upgrade",
  sender: "mentor",
  text: "older model",
  action: "download-model",
  timestamp: "",
};

describe("the mentor's opening messages", () => {
  it("are always the newest openings: the pack's tutor once it loads, and no upgrade notice once the new model serves", async () => {
    const seen: ChatMessage[][] = [];
    function Probe({ initial }: { initial: ChatMessage[] }) {
      seen.push(useMentor({ initialMessages: initial, chapters: [] }).chatMessages);
      return null;
    }
    // A stand-in container, as terminalTabs.test.ts uses: the component renders nothing.
    const container = {
      nodeType: 1,
      tagName: "DIV",
      nodeName: "DIV",
      childNodes: [],
      ownerDocument: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      appendChild: () => {},
      removeChild: () => {},
    };
    const r = createRoot(container as unknown as HTMLElement);
    await act(async () => r.render(React.createElement(Probe, { initial: [welcome("a tutor")] })));
    await act(async () => r.render(React.createElement(Probe, { initial: [welcome("a tutor"), notice] })));
    await act(async () => r.render(React.createElement(Probe, { initial: [welcome("a Python tutor"), notice] })));
    expect(seen.at(-1)!.map((m) => m.text)).toEqual(["acting as a Python tutor", "older model"]);
    // The new model serves: the notice goes, and so it would after exchanges, which stay.
    await act(async () => r.render(React.createElement(Probe, { initial: [welcome("a Python tutor")] })));
    expect(seen.at(-1)!.map((m) => m.text)).toEqual(["acting as a Python tutor"]);
    await act(async () => r.unmount());
  });
});
