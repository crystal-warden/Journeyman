// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ToolchainManifest } from "../../flows/toolchain";
import { CodeMapPanel } from "./CodeMapPanel";
import { noteCodeMapSave, runCodemap } from "./codemap";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const toolchain = { commands: [{ name: "codemap" }] } as unknown as ToolchainManifest;
const answer = (calledFrom: number) => ({
  query: "disposition",
  symbol: "qdesk.rules.disposition",
  matches: [],
  defined: [{ file: "qdesk/rules.py", line: 22 }],
  calledFrom: Array.from({ length: calledFrom }, (_, i) => ({
    file: "triage.py",
    line: 10 + i,
    name: "triage.main",
    certainty: "semantic",
  })),
  calls: [],
  importedBy: [],
  readAt: [],
});
const settle = () =>
  act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
const whereCalls = () => invoke.mock.calls.filter(([, a]) => (a as { args?: string[] }).args?.[1] === "where");

describe("the Code map tab after a save", () => {
  let root: Root;
  let host: HTMLDivElement;
  beforeEach(() => {
    invoke.mockReset();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it("says an answer may be out of date until the map has caught up, then asks again", async () => {
    let calls = 0;
    let finishIndex: () => void = () => {};
    invoke.mockImplementation((_cmd: string, a: { args: string[] }) => {
      if (a.args[1] === "where")
        return Promise.resolve({ stdout: JSON.stringify(answer(++calls)), stderr: "", success: true });
      return new Promise((resolve) => {
        finishIndex = () => resolve({ stdout: "{}", stderr: "", success: true });
      });
    });
    act(() => root.render(<CodeMapPanel toolchain={toolchain} visible onOpen={() => {}} />));
    const input = host.querySelector<HTMLInputElement>('[data-qa="codemap-query"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "disposition");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => host.querySelector<HTMLButtonElement>('[data-qa="codemap-ask"]')!.click());
    await settle();
    expect(host.textContent).toContain("Called from (1)");
    expect(host.querySelector('[data-qa="codemap-updating"]')).toBeNull();

    // A save, and the background index it starts: the old answer stays, said to be updating.
    act(() => noteCodeMapSave());
    const index = runCodemap(toolchain, ["--json", "index"]);
    await settle();
    expect(host.querySelector('[data-qa="codemap-updating"]')?.textContent).toBe("Updating after your last save…");
    expect(whereCalls()).toHaveLength(1);

    // The index finishes: the question is asked again and the note goes.
    finishIndex();
    await act(async () => {
      await index;
    });
    await settle();
    expect(whereCalls()).toHaveLength(2);
    expect(host.textContent).toContain("Called from (2)");
    expect(host.querySelector('[data-qa="codemap-updating"]')).toBeNull();
  });
});
