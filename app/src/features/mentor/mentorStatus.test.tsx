// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import { mount, violations } from "../../a11y/axeRender";
import { HelpColumn } from "../app/HelpColumn";
import { MentorPanel } from "./MentorPanel";
import { statusLabel, stoppedNotice, type MentorStatus } from "./mentorStatus";
import { handleFetchError } from "./useMentor";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const missing: MentorStatus = {
  state: "stopped",
  reason: "server_missing",
  model: "Qwen3-4B",
  server_path: "C:\\Program Files\\Journeyman\\llama-server.exe",
};
const exited: MentorStatus = {
  state: "stopped",
  reason: "exited",
  model: "Qwen3-4B",
  server_path: "/opt/journeyman/llama-server",
};

describe("the mentor status in a few words", () => {
  it("names each state", () => {
    expect(statusLabel({ state: "not_downloaded" })).toBe("Mentor: not downloaded");
    expect(statusLabel({ state: "downloading", percent: 42 })).toBe("Mentor: downloading 42%");
    expect(statusLabel({ state: "starting", model: "Qwen3-4B" })).toBe("Mentor: starting…");
    expect(statusLabel({ state: "ready", model: "Qwen3-4B" })).toBe("Mentor: ready (Qwen3-4B)");
    expect(statusLabel({ state: "stopped", reason: "exited", server_path: "x" })).toBe("Mentor: stopped");
  });
});

describe("what the mentor says when its server is stopped", () => {
  it("names the file and its path, says antivirus may have quarantined it, and says to restore it and add an exception", () => {
    const text = stoppedNotice(missing as Extract<MentorStatus, { state: "stopped" }>);
    expect(text).toContain("possibly by antivirus software");
    expect(text).toContain("quarantined");
    expect(text).toContain("llama-server.exe");
    expect(text).toContain("C:\\Program Files\\Journeyman\\llama-server.exe");
    expect(text).toContain("add an exception");
    expect(text).toContain("restart Journeyman");
  });

  it("never offers the download and never says to switch antivirus off", () => {
    for (const s of [missing, exited]) {
      const text = stoppedNotice(s as Extract<MentorStatus, { state: "stopped" }>);
      expect(text).not.toMatch(/download the local model/i);
      expect(text).not.toMatch(/turn(ing)? (it |your antivirus |the antivirus )?off|disable|switch(ing)? .*off/i);
    }
  });

  it("answers a refused connection from the stopped state with the notice and Try again, not the download", () => {
    const m = handleFetchError(new TypeError("Failed to fetch"), false, missing);
    expect(m.action).toBe("restart-mentor");
    expect(m.text).toContain("quarantined");
    expect(m.text).not.toContain("Download the local model");
  });

  it("offers the download only when the app says nothing is downloaded", () => {
    expect(handleFetchError(new TypeError("Failed to fetch"), false, { state: "not_downloaded" }).action).toBe(
      "download-model",
    );
    for (const s of [
      { state: "starting" },
      { state: "ready" },
      { state: "downloading", percent: 3 },
    ] as MentorStatus[]) {
      expect(handleFetchError(new TypeError("Failed to fetch"), false, s).action).toBeUndefined();
    }
  });
});

const panelProps = {
  chatMessages: [],
  chatInput: "",
  setChatInput: () => {},
  isRagMode: false,
  setIsRagMode: () => {},
  chatLoading: false,
  handleChatSend: () => {},
  showFullChatTooltip: false,
  setShowFullChatTooltip: () => {},
  chatEndRef: { current: null },
  lockedCapabilities: [],
};

describe("the mentor panel for each state", () => {
  it("shows the notice and a Try again that restarts, and no download, when stopped", async () => {
    const onRestart = vi.fn();
    const onDownload = vi.fn();
    const { container, unmount } = await mount(
      <MentorPanel {...panelProps} status={missing} onRestartMentor={onRestart} onDownloadModel={onDownload} />,
    );
    const notice = container.querySelector('[data-qa="mentor-stopped-notice"]')!;
    expect(notice.textContent).toContain("llama-server.exe");
    expect(container.textContent).not.toMatch(/Download the local model/);
    const retry = [...notice.querySelectorAll("button")].find((b) => b.textContent === "Try again")!;
    await act(async () => retry.click());
    expect(onRestart).toHaveBeenCalledTimes(1);
    expect(onDownload).not.toHaveBeenCalled();
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("shows no notice in any other state, and the live region stays mounted for the change", async () => {
    for (const status of [
      null,
      { state: "not_downloaded" },
      { state: "downloading", percent: 5 },
      { state: "starting" },
      { state: "ready", model: "m" },
    ] as (MentorStatus | null)[]) {
      const { container, unmount } = await mount(
        <MentorPanel {...panelProps} status={status} onRestartMentor={() => {}} />,
      );
      const region = container.querySelector('[data-qa="mentor-stopped-notice"]')!;
      expect(region.getAttribute("aria-live")).toBe("polite");
      expect(region.textContent).toBe("");
      await unmount();
    }
  });

  it("puts the restart on a chat message that carries it, and the download on one that carries that", async () => {
    const onRestart = vi.fn();
    const messages = [
      { id: "a", sender: "mentor" as const, text: "stopped", action: "restart-mentor" as const, timestamp: "" },
      { id: "b", sender: "mentor" as const, text: "none", action: "download-model" as const, timestamp: "" },
    ];
    const { container, unmount } = await mount(
      <MentorPanel {...panelProps} chatMessages={messages} onRestartMentor={onRestart} onDownloadModel={() => {}} />,
    );
    const labels = [...container.querySelectorAll(".chat-message-action button")].map((b) => b.textContent);
    expect(labels).toEqual(["Try again", expect.stringContaining("Download the local model")]);
    await unmount();
  });
});

describe("the help column's header", () => {
  const column = (device: string) => (
    <HelpColumn
      tab="mentor"
      onTab={() => {}}
      lesson={null}
      stuck={null}
      mentor={<p>chat</p>}
      device={device}
      onDevice={() => {}}
    />
  );

  it("shows the status and says each change in a polite live region", async () => {
    const { container, rerender, unmount } = await mount(column("Mentor: starting…"));
    const live = () => container.querySelector('[data-qa="help-device-live"]')!;
    expect(container.querySelector('button[data-qa="help-device"]')!.textContent).toBe("Mentor: starting…");
    expect(live().getAttribute("aria-live")).toBe("polite");
    expect(live().getAttribute("role")).toBe("status");
    await rerender(column("Mentor: ready (Qwen3-4B)"));
    expect(live().textContent).toBe("Mentor: ready (Qwen3-4B)");
    await rerender(column("Mentor: stopped"));
    expect(live().textContent).toBe("Mentor: stopped");
    await unmount();
  });

  it("says a download's progress in steps of 25 so the live region does not say every percent", async () => {
    const { container, rerender, unmount } = await mount(column("Mentor: downloading 3%"));
    const live = () => container.querySelector('[data-qa="help-device-live"]')!.textContent;
    expect(live()).toBe("Mentor: downloading 0%");
    await rerender(column("Mentor: downloading 24%"));
    expect(live()).toBe("Mentor: downloading 0%");
    await rerender(column("Mentor: downloading 26%"));
    expect(live()).toBe("Mentor: downloading 25%");
    expect(container.querySelector('button[data-qa="help-device"]')!.textContent).toBe("Mentor: downloading 26%");
    await unmount();
  });
});
