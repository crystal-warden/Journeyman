import { describe, it, expect } from "vitest";
import { debuggerStops, toWorkspaceFile } from "./pdb";

describe("following pdb", () => {
  it("reads where pdb stopped, in order, and nothing else", () => {
    const out =
      "> /Users/learner/Library/x/workspaces/python/bp.py(4)tally()\n-> breakpoint()\n(Pdb) p total\n0\n(Pdb) n\n" +
      "> /Users/learner/Library/x/workspaces/python/bp.py(5)tally()\n-> total += n\n(Pdb) ";
    expect(debuggerStops(out)).toEqual([
      { path: "/Users/learner/Library/x/workspaces/python/bp.py", line: 4, function: "tally" },
      { path: "/Users/learner/Library/x/workspaces/python/bp.py", line: 5, function: "tally" },
    ]);
    expect(debuggerStops("> C:\\Users\\f\\ws\\desk.py(9)<module>()\r\n")).toEqual([
      { path: "C:\\Users\\f\\ws\\desk.py", line: 9, function: "<module>" },
    ]);
    expect(debuggerStops("total > 3 (yes)\n")).toEqual([]);
  });

  it("names the workspace file an absolute path points at, the longest match, or none", () => {
    const files = ["desk.py", "qdesk/desk.py", "triage.py"];
    expect(toWorkspaceFile("/x/workspaces/python/qdesk/desk.py", files)).toBe("qdesk/desk.py");
    expect(toWorkspaceFile("/x/workspaces/python/desk.py", files)).toBe("desk.py");
    expect(toWorkspaceFile("C:\\x\\ws\\triage.py", files)).toBe("triage.py");
    expect(toWorkspaceFile("/usr/lib/python3.14/pdb.py", files)).toBeNull();
  });
});
