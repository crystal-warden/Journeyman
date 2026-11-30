import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { breakpointsFor, MARK, parseEvent, pythonDebug } from "./pythonDebugger";
import { debugCommandFor, symbolOf } from "./usePythonDebugger";

const sent = () => invoke.mock.calls.map(([, a]) => JSON.parse((a as { line: string }).line.slice(MARK.length)));

describe("the jmdebug protocol, app side", () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue(undefined);
    pythonDebug.receive({ event: "exited", code: 0 }, pythonDebug.runId ?? "t");
  });

  it("answers every waiting question when the program ends, so the panel never awaits a gone process", async () => {
    pythonDebug.receive({ event: "ready", protocol: "jmdebug/1" } as never, "run-1");
    const vars = pythonDebug.variables(3);
    const watch = pythonDebug.evaluate("total", 0);
    pythonDebug.runEnded("run-1", 1);
    expect(await vars).toEqual([]);
    expect(await watch).toEqual({ expr: "total", error: "the program has ended" });
    // Asked after the end, they answer at once.
    expect(await pythonDebug.variables(3)).toEqual([]);
  });

  it("reads only marked lines as events; the program's own stderr is not one", () => {
    expect(parseEvent(`${MARK}{"event":"ready","protocol":"jmdebug/1"}`)).toEqual({
      event: "ready",
      protocol: "jmdebug/1",
    });
    expect(parseEvent("Traceback (most recent call last):")).toBeNull();
    expect(parseEvent(`${MARK}{not json`)).toBeNull();
  });

  it("sends breakpoints per file, a condition only where one is set", () => {
    expect(breakpointsFor({ "desk.py": [4, 9] }, { "desk.py:9": "n > 3" })).toEqual({
      "desk.py": [{ line: 4 }, { line: 9, condition: "n > 3" }],
    });
  });

  it("names the file to debug from the terminal's directory", () => {
    expect(debugCommandFor("desk.py", "")).toBe("debug desk.py");
    expect(debugCommandFor("app/desk.py", "app")).toBe("debug desk.py");
    expect(debugCommandFor("qdesk/report.py", "app")).toBe("debug ../qdesk/report.py");
    expect(debugCommandFor("my files/desk.py", "")).toBe('debug "my files/desk.py"');
  });

  it("asks the code map about a frame's function by its dotted name, never about module level", () => {
    expect(symbolOf({ id: 1, name: "tally", file: "qdesk/report.py", line: 3 })).toBe("qdesk.report.tally");
    expect(symbolOf({ id: 2, name: "<module>", file: "desk.py", line: 14 })).toBeNull();
  });

  it("talks to the run that said ready, and answers each variables request with its reply", async () => {
    pythonDebug.receive({ event: "ready", protocol: "jmdebug/1" }, "tab-2");
    await pythonDebug.send({ cmd: "continue" });
    expect(invoke).toHaveBeenLastCalledWith("interactive_input", expect.objectContaining({ runId: "tab-2" }));
    const reply = pythonDebug.variables(3);
    pythonDebug.receive(
      { event: "variables", ref: 3, variables: [{ name: "n", value: "4", type: "int", variables_reference: 0 }] },
      "tab-2",
    );
    expect(await reply).toEqual([{ name: "n", value: "4", type: "int", variables_reference: 0 }]);
    expect(sent()).toEqual([{ cmd: "continue" }, { cmd: "variables", ref: 3 }]);
  });

  it("stops a paused program through the debugger, a running one as Ctrl+C would", async () => {
    pythonDebug.receive({ event: "ready", protocol: "jmdebug/1" }, "tab-1");
    pythonDebug.receive(
      { event: "stopped", reason: "breakpoint", file: "desk.py", line: 4, frames: [], watches: [] },
      "tab-1",
    );
    await pythonDebug.stopRun();
    expect(sent()).toEqual([{ cmd: "stop" }]);
    invoke.mockClear();
    pythonDebug.receive(
      { event: "stopped", reason: "step", file: "desk.py", line: 5, frames: [], watches: [] },
      "tab-1",
    );
    await pythonDebug.send({ cmd: "continue" });
    await pythonDebug.stopRun();
    expect(invoke).toHaveBeenLastCalledWith("interactive_stop", { runId: "tab-1" });
  });

  it("ends the session when its run ends without saying so, and sends nothing after", async () => {
    pythonDebug.receive({ event: "ready", protocol: "jmdebug/1" }, "tab-1");
    const seen: string[] = [];
    const off = pythonDebug.subscribe((e) => seen.push(e.event));
    pythonDebug.runEnded("tab-9", 1);
    expect(pythonDebug.runId).toBe("tab-1");
    pythonDebug.runEnded("tab-1", 137);
    expect(seen).toEqual(["exited"]);
    await pythonDebug.send({ cmd: "continue" });
    expect(invoke).not.toHaveBeenCalled();
    off();
  });
});
