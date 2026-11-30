import { describe, it, expect, vi, beforeEach } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invokeMock(...a) }));

import { executeBuiltInCommand } from "./terminalBuiltins";
import { parseHeadTailArgs, sliceLines } from "./terminalParsers";

const numbered = (n: number) => Array.from({ length: n }, (_, i) => `row ${i + 1}`).join("\n") + "\n";

async function run(cmd: string, cwd = "") {
  let lines: string[] = [];
  const setTerminalLines = ((u: string[] | ((p: string[]) => string[])) => {
    lines = typeof u === "function" ? u(lines) : u;
  }) as never;
  const res = await executeBuiltInCommand({
    mainCommand: cmd.split(" ")[0],
    parts: cmd.split(" "),
    cmd,
    currentPrompt: "$",
    currentCwd: cwd,
    isTauri: true,
    setCwd: () => {},
    setTerminalLines,
    refreshFiles: () => {},
  });
  return { ...res, lines };
}

describe("head and tail built-ins", () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it("parses -n N, -nN, -N and the default", () => {
    expect(parseHeadTailArgs("head", ["head", "a.csv"])).toEqual({ file: "a.csv", lines: 10 });
    expect(parseHeadTailArgs("head", ["head", "-n", "3", "a.csv"])).toEqual({ file: "a.csv", lines: 3 });
    expect(parseHeadTailArgs("tail", ["tail", "a.csv", "-n5"])).toEqual({ file: "a.csv", lines: 5 });
    expect(parseHeadTailArgs("tail", ["tail", "-2", "a.csv"])).toEqual({ file: "a.csv", lines: 2 });
  });

  it("rejects missing operands, extra arguments and bad counts", () => {
    expect(parseHeadTailArgs("head", ["head"])).toEqual({ error: "head: missing file operand" });
    expect(parseHeadTailArgs("head", ["head", "-n", "3"])).toEqual({ error: "head: missing file operand" });
    expect(parseHeadTailArgs("tail", ["tail", "a", "b"])).toEqual({ error: "tail: too many arguments" });
    expect(parseHeadTailArgs("head", ["head", "-n"])).toEqual({ error: "head: option requires an argument -- 'n'" });
    for (const bad of ["0", "-1", "abc", "1.5", "10001"]) {
      expect(parseHeadTailArgs("head", ["head", "-n", bad, "a"])).toHaveProperty("error");
    }
    expect(parseHeadTailArgs("head", ["head", "-x", "a"])).toHaveProperty("error");
    expect(parseHeadTailArgs("head", ["head", "-n", "10000", "a"])).toEqual({ file: "a", lines: 10000 });
  });

  it("slices lines without counting the final newline", () => {
    expect(sliceLines(numbered(5), 2, "head")).toBe("row 1\nrow 2");
    expect(sliceLines(numbered(5), 2, "tail")).toBe("row 4\nrow 5");
    expect(sliceLines("a\nb", 10, "tail")).toBe("a\nb");
    expect(sliceLines("", 3, "head")).toBe("");
  });

  it("head shows the first 10 lines through the same read command as cat", async () => {
    invokeMock.mockResolvedValue(numbered(25));
    const r = await run("head data/export.csv", "work");
    expect(invokeMock).toHaveBeenCalledWith("cat_workspace_file", { relativePath: "data/export.csv", cwd: "work" });
    expect(r.success).toBe(true);
    expect(r.lines[1].split("\n")).toHaveLength(10);
    expect(r.lines[1].startsWith("row 1\n")).toBe(true);
  });

  it("tail -n 3 shows the last 3 lines", async () => {
    invokeMock.mockResolvedValue(numbered(25));
    const r = await run("tail -n 3 export.csv");
    expect(r.lines[1]).toBe("row 23\nrow 24\nrow 25");
  });

  it("refuses a path outside the workspace without reading", async () => {
    const r = await run("head ../secret.txt");
    expect(r.success).toBe(false);
    expect(invokeMock).not.toHaveBeenCalled();
  });

  it.each([
    ["cat: x: No such file or directory", "head: x: No such file or directory"],
    ["cat: x: Is a directory", "head: x: Is a directory"],
    [
      "cat: x is 9 MB, too large to open here (the limit is 4 MB)",
      "head: x is 9 MB, too large to open here (the limit is 4 MB)",
    ],
    ["stream did not contain valid UTF-8", "stream did not contain valid UTF-8"],
  ])("reports the backend failure %s under its own name", async (err, want) => {
    invokeMock.mockImplementation(async () => {
      throw err;
    });
    const r = await run("head x");
    expect(r.success).toBe(false);
    expect(r.lines[1]).toBe(want);
  });

  it("shows the argument error and does not read", async () => {
    const r = await run("tail");
    expect(r.success).toBe(false);
    expect(r.lines[1]).toBe("tail: missing file operand");
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
