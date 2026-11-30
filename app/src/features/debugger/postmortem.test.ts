import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { describeShape, postmortemCommand, ranges, usePostmortem } from "./postmortem";
import { MARK, parseEvent, pythonDebug } from "./pythonDebugger";

describe("the post-mortem, app side", () => {
  it("runs a failed run or test again under the post-mortem, and nothing else", () => {
    expect(postmortemCommand("run", ["lots.py", "May"])).toBe("debug --postmortem lots.py May");
    expect(postmortemCommand("test", ["-v", "tests.test_desk"])).toBe("debug --postmortem -m unittest tests.test_desk");
    expect(postmortemCommand("test", [])).toBe("debug --postmortem -m unittest");
    expect(postmortemCommand("run", [])).toBeNull();
    expect(postmortemCommand("run", ["-c", "print(1)"])).toBeNull();
    expect(postmortemCommand("codemap", ["where", "x"])).toBeNull();
  });

  it("says what a value was, never all of what it held", () => {
    expect(describeShape({ type: "int", value: "4" })).toBe("int 4");
    expect(describeShape({ type: "dict", length: 1, keys: ["'vendor'"] })).toBe("dict, 1 key: 'vendor'");
    expect(describeShape({ type: "dict", length: 30, keys: ["'a'", "'b'"] })).toBe("dict, 30 keys: 'a', 'b', …");
    expect(describeShape({ type: "list", length: 3, item_types: ["int"] })).toBe("list of 3 (int)");
    expect(describeShape({ type: "str", length: 5, value: "'hello'" })).toBe("str of 5: 'hello'");
    expect(describeShape({ type: "Lot", attributes: ["code", "units"] })).toBe("Lot with code, units");
  });

  it("writes lines that never ran as ranges", () => {
    expect(ranges([9, 3, 7, 8])).toEqual([
      { start: 3, text: "3" },
      { start: 7, text: "7–9" },
    ]);
  });

  it("keeps the report the debugger printed on stderr", () => {
    usePostmortem.getState().offer("debug --postmortem lots.py", "ch1");
    const line = `${MARK}${JSON.stringify({ event: "postmortem", report: { lines: { "lots.py": [1, 2] }, not_run: {}, failures: [] } })}`;
    pythonDebug.receive(parseEvent(line)!, "tab-1");
    expect(usePostmortem.getState().report?.lines).toEqual({ "lots.py": [1, 2] });
    expect(usePostmortem.getState().chapterId).toBe("ch1");
  });
});
