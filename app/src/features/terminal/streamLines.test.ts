import { describe, expect, it } from "vitest";
import { mergeStream, LINE_CUT_MARK } from "./streamLines";

describe("streamed output into terminal lines", () => {
  it("splits complete lines and closes on a trailing newline", () => {
    expect(mergeStream({ lines: ["$ cargo run"], open: false }, "a\nb\n")).toEqual({
      lines: ["$ cargo run", "a", "b"],
      open: false,
    });
  });

  it("keeps a prompt without a newline visible, then continues it", () => {
    let s = mergeStream({ lines: [], open: false }, "Guess: ");
    expect(s).toEqual({ lines: ["Guess: "], open: true });
    s = mergeStream(s, "too high\nGuess: ");
    expect(s).toEqual({ lines: ["Guess: too high", "Guess: "], open: true });
  });

  it("joins a line split across chunks and normalizes CRLF", () => {
    let s = mergeStream({ lines: [], open: false }, "You gue");
    s = mergeStream(s, "ssed: 42\r\n");
    expect(s).toEqual({ lines: ["You guessed: 42"], open: false });
  });

  it("ignores empty chunks", () => {
    const s = { lines: ["x"], open: true };
    expect(mergeStream(s, "")).toBe(s);
  });
});

describe("bounded streaming", () => {
  it("cuts a line at the limit, marks it, and drops the rest of it until the newline", () => {
    let s = mergeStream({ lines: [], open: false }, "x".repeat(100), { maxLineChars: 50 });
    expect(s.lines[0]).toBe("x".repeat(50) + LINE_CUT_MARK);
    s = mergeStream(s, "y".repeat(1000), { maxLineChars: 50 });
    expect(s.lines).toEqual(["x".repeat(50) + LINE_CUT_MARK]);
    s = mergeStream(s, "\nafter\n", { maxLineChars: 50 });
    expect(s.lines).toEqual(["x".repeat(50) + LINE_CUT_MARK, "after"]);
  });

  it("keeps only the newest lines when asked, and the open line survives", () => {
    const old = { lines: Array.from({ length: 10 }, (_, i) => `l${i}`), open: false };
    const s = mergeStream(old, "a\nb\nc", { maxLines: 5 });
    expect(s.lines).toEqual(["l8", "l9", "a", "b", "c"]);
    expect(s.open).toBe(true);
    const t = mergeStream(s, "c2\n", { maxLines: 5 });
    expect(t.lines).toEqual(["l8", "l9", "a", "b", "cc2"]);
  });

  it("bounds total characters by dropping the oldest lines", () => {
    let s: { lines: string[]; open: boolean } = { lines: [], open: false };
    for (let i = 0; i < 100; i++) s = mergeStream(s, `${"z".repeat(99)}\n`, { maxTotalChars: 1000 });
    expect(s.lines.reduce((n, l) => n + l.length, 0)).toBeLessThanOrEqual(1000);
    expect(s.lines.length).toBeGreaterThan(5);
  });

  it("does not touch the old lines it keeps (a chunk costs what it brings)", () => {
    const old = { lines: Array.from({ length: 2000 }, (_, i) => `line ${i}`), open: false };
    let s = old;
    for (let i = 0; i < 5000; i++) s = mergeStream(s, `new ${i}\n`, { maxLines: 2000 });
    expect(s.lines.length).toBe(2000);
    expect(s.lines[1999]).toBe("new 4999");
    expect(s.lines[0]).toBe("new 3000");
    expect(old.lines.length).toBe(2000); // the input is never mutated
  });
});
