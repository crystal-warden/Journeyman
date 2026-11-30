import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { hasCodeMap, where, indexWorkspace, noteCodeMapSave, runCodemap, useCodeMapFreshness } from "./codemap";
import { CodeMapPanel } from "./CodeMapPanel";
import type { ToolchainManifest } from "../../flows/toolchain";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const toolchain = { commands: [{ name: "run" }, { name: "codemap" }] } as unknown as ToolchainManifest;

describe("the code map", () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it("is offered only by a pack that declares a codemap command", () => {
    expect(hasCodeMap(toolchain)).toBe(true);
    expect(hasCodeMap({ commands: [{ name: "run" }] } as unknown as ToolchainManifest)).toBe(false);
    expect(hasCodeMap(null)).toBe(false);
  });

  it("asks the pack's codemap command and reads its JSON answer", async () => {
    const answer = {
      query: "disposition",
      symbol: "qdesk.rules.disposition",
      matches: [],
      defined: [],
      calledFrom: [{ file: "triage.py", line: 9, name: "triage.main", certainty: "semantic" }],
      calls: [],
      importedBy: [],
      readAt: [],
    };
    invoke.mockResolvedValue({ stdout: JSON.stringify(answer), stderr: "", success: true });
    expect(await where(toolchain, "disposition")).toEqual(answer);
    expect(invoke).toHaveBeenCalledWith(
      "run_toolchain",
      expect.objectContaining({ command: "codemap", args: ["--json", "where", "disposition"] }),
    );
  });

  it("a failed run is an error with its last line, not an empty answer", async () => {
    invoke.mockResolvedValue({
      stdout: "",
      stderr: "Traceback...\nModuleNotFoundError: No module named 'jedi'",
      success: false,
    });
    await expect(indexWorkspace(toolchain)).rejects.toThrow("No module named 'jedi'");
  });

  it("opens on what it can answer, before any question", () => {
    const html = renderToStaticMarkup(<CodeMapPanel toolchain={toolchain} visible onOpen={() => {}} />);
    expect(html).toContain("Type the name of a function, class or variable in your code");
    expect(html).toContain('data-qa="codemap-query"');
  });

  it("runs one code map command at a time, in the order asked", async () => {
    const finishers: Array<() => void> = [];
    invoke.mockImplementation(
      () => new Promise((resolve) => finishers.push(() => resolve({ stdout: "{}", stderr: "", success: true }))),
    );
    const flush = async () => {
      for (let i = 0; i < 5; i++) await Promise.resolve();
    };
    const first = runCodemap(toolchain, ["--json", "index"]);
    const second = runCodemap(toolchain, ["--json", "where", "x"]);
    await flush();
    expect(invoke).toHaveBeenCalledTimes(1);
    finishers.shift()?.();
    await first;
    await flush();
    expect(invoke).toHaveBeenCalledTimes(2);
    expect((invoke.mock.calls[1][1] as { args: string[] }).args).toEqual(["--json", "where", "x"]);
    finishers.shift()?.();
    await second;
  });

  it("is behind the last save until a command that started after it has finished", async () => {
    let finish: () => void = () => {};
    invoke.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ stdout: "{}", stderr: "", success: true });
        }),
    );
    noteCodeMapSave();
    const behind = () => {
      const s = useCodeMapFreshness.getState();
      return s.covered < s.saved;
    };
    expect(behind()).toBe(true);
    const run = runCodemap(toolchain, ["--json", "index"]);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(behind()).toBe(true);
    finish();
    await run;
    expect(behind()).toBe(false);
  });
});
