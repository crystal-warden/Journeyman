import { describe, it, expect, vi, beforeEach } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));

import { executeExecutableDirect, type TerminalRunnerContext } from "./terminalRunner";
import { runsInHostMode, type ToolchainManifest } from "../../flows/toolchain";

const host: ToolchainManifest = { kind: "quill", id: "quill-1", binary: "quill", sandbox: { mode: "host" } };
const confined: ToolchainManifest = { kind: "python", binary: "python3" };

function ctx(toolchain: ToolchainManifest | null): TerminalRunnerContext {
  const ref = <T>(current: T) => ({ current });
  return {
    toolchain,
    setTerminalLines: () => {},
    onWorkspaceChange: () => {},
    setPausedCheckpoint: () => {},
    setRunning: () => {},
    stderrStateRef: ref({ lines: [], open: false }),
    stderrProcessedCountRef: ref(0),
    runningRef: ref(null),
    interactiveExitResolverRef: ref(null),
    onSetupEvent: () => {},
  } as unknown as TerminalRunnerContext;
}

// A program the learner built (`./tally`) goes to the backend with the active pack's toolchain, so a host-mode pack's
// programs run in its attested host mode, and the terminal's host-mode notice, which reads the same toolchain, covers them.
describe("a workspace program run from the terminal", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it.each([
    ["host", host],
    ["confined", confined],
    ["none", null],
  ] as const)("sends the active pack's toolchain (%s) with the redirected run", async (_name, toolchain) => {
    invokeMock.mockResolvedValue({ stdout: "Units received: 1480\n", stderr: "", success: true, code: 0 });
    await executeExecutableDirect(
      ctx(toolchain),
      "./tally",
      ["./tally"],
      "tally",
      "$",
      "./tally > out.txt",
      "",
      { path: "out.txt", append: false } as never,
      { valid: true, path: "out.txt" } as never,
    );
    expect(invokeMock).toHaveBeenCalledWith("run_workspace_executable_direct", {
      relativePath: "tally",
      args: [],
      cwd: null,
      toolchain,
    });
  });

  it("sends the active pack's toolchain with the interactive run, the same one the notice reads", async () => {
    const c = ctx(host);
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === "run_workspace_executable") {
        queueMicrotask(() => c.interactiveExitResolverRef.current?.({ success: true }));
        return { started: true, prepare: null };
      }
      return null;
    });
    const res = await executeExecutableDirect(c, "./tally", ["./tally"], "tally", "$", "./tally", "", null, null);
    expect(res.success).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith("run_workspace_executable", {
      relativePath: "tally",
      args: [],
      cwd: null,
      runId: null,
      toolchain: host,
    });
    expect(runsInHostMode(c.toolchain)).toBe(true);
  });
});
