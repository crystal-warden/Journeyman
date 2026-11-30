// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, createRef } from "react";
import { mount, violations } from "./axeRender";
import { MentorPanel } from "../features/mentor/MentorPanel";
import { TerminalPanel } from "../features/terminal/TerminalPanel";
import { CodeMapPanel } from "../features/codemap/CodeMapPanel";
import { MapFindings } from "../features/codemap/MapFindings";
import { useCodeMapQuestion } from "../features/codemap/diagnostics";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const noop = () => {};
const status = (c: HTMLElement) => c.querySelector('[role="status"]')?.textContent ?? "";

function mentor(over: Partial<Parameters<typeof MentorPanel>[0]>) {
  return (
    <MentorPanel
      chatMessages={[]}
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

describe("axe itself", () => {
  it("flags an unnamed button, so a clean run above means something", async () => {
    const { container, unmount } = await mount(<button type="button">✕</button>);
    // The glyph gives it a name by content, so strip it to leave the button truly empty.
    container.querySelector("button")!.textContent = "";
    expect((await violations(container)).join()).toContain("button-name");
    await unmount();
  });
});

describe("the mentor's live regions", () => {
  it("is not itself live, and announces a finished answer once through a status node", async () => {
    const user = { id: "1", sender: "user" as const, text: "What is a list?", timestamp: "10:00" };
    const answer = { id: "2", sender: "mentor" as const, text: "A list holds items in order.", timestamp: "10:01" };
    const { container, unmount } = await mount(mentor({ chatMessages: [user], chatLoading: true, pendingWords: 12 }));
    expect(container.querySelector('[role="log"]')?.getAttribute("aria-live")).toBe("off");
    expect(status(container)).toBe("Mentor is thinking");
    expect(container.textContent).toContain("Writing… 12 words so far");
    await unmount();
    const done = await mount(mentor({ chatMessages: [user, answer] }));
    expect(status(done.container)).toBe("Mentor answered. A list holds items in order.");
    await done.unmount();
  });
});

describe("the terminal's live regions", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("announces a burst of output as one short summary and leaves the log silent", async () => {
    const many = Array.from({ length: 200 }, (_, i) => `line ${i}`);
    const { createRoot } = await import("react-dom/client");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(<TerminalPanel terminalLines={["$ run"]} programRunning />));
    expect(host.querySelector('[role="log"]')?.getAttribute("aria-live")).toBe("off");
    expect(status(host)).toBe("");
    await act(async () => root.render(<TerminalPanel terminalLines={["$ run", ...many]} programRunning={false} />));
    await act(async () => {
      vi.advanceTimersByTime(800);
    });
    expect(status(host)).toBe("Program finished, 200 lines. The last line reads line 199");
    // The whole output is still there to read as text.
    expect(host.querySelector('[role="log"]')?.textContent).toContain("line 0");
    await act(async () => root.unmount());
    host.remove();
  });
});

describe("the code map", () => {
  beforeEach(() => invoke.mockReset());

  it("names each map button with its symbol and keeps the semantic note readable without hover", async () => {
    const answer = {
      query: "disposition",
      symbol: "qdesk.rules.disposition",
      matches: [],
      defined: [{ file: "qdesk/rules.py", line: 3 }],
      calledFrom: [
        {
          file: "triage.py",
          line: 9,
          name: "triage.main",
          certainty: "semantic",
          note: "reached through a call the map could not resolve",
        },
      ],
      calls: [],
      importedBy: [],
      readAt: [],
    };
    invoke.mockResolvedValue({ stdout: JSON.stringify(answer), stderr: "", success: true });
    const { container, unmount } = await mount(
      <CodeMapPanel toolchain={{ commands: [{ name: "codemap" }] } as never} visible onOpen={noop} />,
    );
    await act(async () => useCodeMapQuestion.getState().ask("disposition"));
    expect(status(container)).toBe("Map for qdesk.rules.disposition. Defined at 1, called from 1, calls 0.");
    const note = container.querySelector(".codemap-semantic")?.parentElement?.querySelector(".sr-only");
    expect(note?.textContent).toContain("could not resolve");
    expect(await violations(container)).toEqual([]);
    await unmount();

    const frames = [
      { file: "transform.py", line: 2, function: "normalize" },
      { file: "main.py", line: 3, function: "run" },
    ];
    const sinceGreen = [
      {
        test: "gates.test_desk.Gate.test_report",
        findings: [
          { outcome: "candidate" as const, claim: "on_path", subject: "desk.tally", reach: "likely" as const },
        ],
      },
    ];
    const findings = await mount(
      <MapFindings
        findings={[{ outcome: "confirmed", claim: "raised_at", site: "main.py:4", function: "main" }]}
        frames={frames}
        sinceGreen={sinceGreen}
        forChapter="c"
        chapterId="c"
        onOpen={noop}
      />,
    );
    const names = [...findings.container.querySelectorAll("button.map-observed-map")].map((b) =>
      b.getAttribute("aria-label"),
    );
    expect(names).toEqual(["Map transform.normalize", "Map main.run", "Map desk.tally"]);
    expect(await violations(findings.container)).toEqual([]);
    await findings.unmount();
  });
});
