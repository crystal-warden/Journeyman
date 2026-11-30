import { describe, it, expect, vi } from "vitest";
import { executeWalkthroughAndSpecial, type TerminalRunnerContext } from "./terminalRunner";

function ctx(events: string[]) {
  const lines: string[] = [];
  const onSetupEvent = vi.fn();
  const c = {
    toolchain: { binary: "python", events },
    isTauri: false,
    setTerminalLines: (f: (prev: string[]) => string[]) => lines.splice(0, lines.length, ...f(lines)),
    onSetupEvent,
  } as unknown as TerminalRunnerContext;
  return { c, lines, onSetupEvent };
}

describe("python --version in the terminal", () => {
  it("names the interpreter and moves a step that waits for it", async () => {
    for (const cmd of ["python --version", "python3 --version", "python -V"]) {
      const { c, lines, onSetupEvent } = ctx(["python_file_opened", "python_version_checked"]);
      const parts = cmd.split(" ");
      const out = await executeWalkthroughAndSpecial(c, cmd, parts, parts[0], "~ $", "");
      expect(out.handled).toBe(true);
      expect(lines[0]).toBe(`~ $ ${cmd}`);
      expect(lines[1]).toMatch(/^Python 3/);
      expect(onSetupEvent).toHaveBeenCalledWith("python_version_checked");
    }
  });

  it("is an ordinary command in a pack that does not declare the event", async () => {
    const { c, onSetupEvent } = ctx([]);
    const out = await executeWalkthroughAndSpecial(c, "python --version", ["python", "--version"], "python", "~ $", "");
    expect(out.handled).toBe(false);
    expect(onSetupEvent).not.toHaveBeenCalled();
  });
});
