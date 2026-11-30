import { afterEach, describe, expect, it, vi } from "vitest";
import { isToolStatusLine, noticeIfStillRunning, STILL_RUNNING_LINE } from "./terminalStatus";

describe("a tool's status lines are told apart from the program's output", () => {
  it("marks cargo's padded status words and the exit line", () => {
    for (const line of [
      "   Compiling guessing_game v0.1.0 (/Users/learner/Library/Application Support/x/guessing_game)",
      "    Finished `dev` profile [unoptimized + debuginfo] target(s) in 0.00s",
      "     Running `target/debug/guessing_game`",
      "[process exited with code 0]",
      "[process exited with code 101]",
      "[stopped at the time limit]",
    ])
      expect(isToolStatusLine(line)).toBe(true);
  });

  it("leaves the program's own lines, errors and warnings as they are", () => {
    for (const line of [
      "Hello, world!",
      "Running the nightly report",
      "error[E0308]: mismatched types",
      "warning: unused variable: `x`",
      "running 3 tests",
      "test result: ok. 3 passed; 0 failed",
      "",
    ])
      expect(isToolStatusLine(line)).toBe(false);
  });
});

describe("a batch run that goes quiet", () => {
  afterEach(() => vi.useRealTimers());

  it("says it is still running, and that Ctrl+C stops it, once the wait passes", () => {
    vi.useFakeTimers();
    const show = vi.fn();
    const end = noticeIfStillRunning(show, 3000);
    vi.advanceTimersByTime(2999);
    expect(show).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(show).toHaveBeenCalledTimes(1);
    expect(end()).toBe(true);
    expect(STILL_RUNNING_LINE).toMatch(/still running.*Ctrl\+C stops it/);
    expect(isToolStatusLine(STILL_RUNNING_LINE)).toBe(true);
  });

  it("says nothing for a run that finishes in time", () => {
    vi.useFakeTimers();
    const show = vi.fn();
    const end = noticeIfStillRunning(show, 3000);
    vi.advanceTimersByTime(1000);
    expect(end()).toBe(false);
    vi.advanceTimersByTime(10000);
    expect(show).not.toHaveBeenCalled();
  });
});
