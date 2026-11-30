// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { act, createRef } from "react";
import { mount } from "../../a11y/axeRender";
import { MentorPanel } from "./MentorPanel";
import { markAnswer } from "./aiMarking";
import type { ChatMessage } from "../../types";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const noop = () => {};

/** Marking is never skipped: when signing fails the answer still says, machine-readably, that an AI wrote it. */
describe("marking an answer when signing fails", () => {
  it("still carries the AI marking, without signature fields, and says the signature is missing", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "serving_model") return "Qwen3-4B-Instruct-2507-Q4_K_M";
      throw new Error("no device key");
    });
    const provenance = await markAnswer("A list holds items.", "2026-11-08T10:00:00Z");
    expect(provenance.unsigned).toBe(true);
    expect(provenance.sig).toBeUndefined();

    const msg: ChatMessage = { id: "m-1", sender: "mentor", text: "A list holds items.", timestamp: "", provenance };
    const { container, unmount } = await mount(
      <MentorPanel
        chatMessages={[msg]}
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
    const el = container.querySelector<HTMLElement>(".chat-message.mentor")!;
    expect(el.getAttribute("data-ai-generated")).toBe("true");
    expect(el.getAttribute("data-ai-generator")).toBe("Journeyman mentor");
    expect(el.getAttribute("data-ai-digital-source-type")).toContain("trainedAlgorithmicMedia");
    expect(el.getAttribute("data-ai-signature")).toBe("missing");
    expect(el.hasAttribute("data-ai-sha256")).toBe(false);
    expect(el.hasAttribute("data-ai-key")).toBe(false);
    // The visible badge stays.
    expect(el.querySelector(".badge-ai")?.textContent).toBe("AI-generated");

    // Copying from it still produces the marked HTML flavour, and the plain text stays as selected.
    const data: Record<string, string> = {};
    window.getSelection = (() => ({ toString: () => "A list holds items." })) as never;
    const copy = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(copy, "clipboardData", { value: { setData: (t: string, v: string) => (data[t] = v) } });
    await act(async () => {
      el.dispatchEvent(copy);
    });
    expect(data["text/plain"]).toBe("A list holds items.");
    const html = data["text/html"];
    expect(html).toContain('data-ai-generated="true"');
    expect(html).toContain('data-ai-signature="missing"');
    expect(html).not.toContain("data-ai-sha256");
    const json = JSON.parse(html.match(/<script type="application\/ld\+json">(.*)<\/script>/)![1]);
    expect(json.digitalSourceType).toContain("trainedAlgorithmicMedia");
    expect(json.creator.name).toBe("Journeyman mentor");
    expect(json.tool).toBe("Qwen3-4B-Instruct-2507-Q4_K_M");
    expect(json.provenance).toEqual({ signature: "missing" });
    await unmount();
  });

  it("keeps the signed marking when signing works", async () => {
    const signed = {
      generator: "Journeyman mentor",
      digitalSourceType: "x",
      model: null,
      created: "t",
      sha256: "a",
      key: "b",
      sig: "c",
    };
    invoke.mockImplementation(async (cmd: string) => (cmd === "serving_model" ? null : signed));
    expect(await markAnswer("hi", "t")).toEqual(signed);
  });
});
