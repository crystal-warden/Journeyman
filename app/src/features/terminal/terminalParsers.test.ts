import { describe, expect, it } from "vitest";
import {
  hasRefusedOperator,
  hasStreamRedirection,
  isRustupInstallLine,
  STREAM_OPERATOR_UNSUPPORTED_MSG,
} from "./terminalParsers";

describe("the book's rustup installer line", () => {
  it("is not refused for its pipe, so chapter 1's first step can advance", () => {
    const line = "curl --proto '=https' --tlsv1.2 https://sh.rustup.rs -sSf | sh";
    expect(hasRefusedOperator(line)).toBe(true);
    expect(isRustupInstallLine(line)).toBe(true);
    expect(isRustupInstallLine("cat notes.txt | sh")).toBe(false);
  });
});

describe("stream redirection", () => {
  it("is recognised, so the terminal can say plainly that it is not supported", () => {
    expect(hasStreamRedirection("python -m unittest 2>&1")).toBe(true);
    expect(hasStreamRedirection("python x.py 2> err.txt")).toBe(true);
    expect(hasStreamRedirection("python x.py &>all.txt")).toBe(true);
    expect(hasStreamRedirection("python x.py > out.txt")).toBe(false);
    expect(hasStreamRedirection("python x.py >> out.txt")).toBe(false);
    expect(hasStreamRedirection("python x.py out2.txt > a.txt")).toBe(false);
    expect(hasStreamRedirection("python x.py '2>&1'")).toBe(false);
  });

  it("is answered with a message that names redirection and says both streams are shown", () => {
    expect(STREAM_OPERATOR_UNSUPPORTED_MSG).toMatch(/not supported/);
    expect(STREAM_OPERATOR_UNSUPPORTED_MSG).toMatch(/standard output and standard error are both shown/);
    expect(STREAM_OPERATOR_UNSUPPORTED_MSG).not.toMatch(/&1"/);
  });
});
