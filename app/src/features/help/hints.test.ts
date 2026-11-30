import { describe, expect, it } from "vitest";
import { extractEarlierWork, extractHints } from "./hints";

describe("extractHints", () => {
  it("lifts the hints list out of a step's text", () => {
    const body = [
      "One test per severity checks its due date.",
      "",
      "**Hints.**",
      "- Which window does a major CAPA get?",
      "- `timedelta(days=n)` adds days to a date.",
      "",
      "-> complete: on event python_test_passed",
    ].join("\n");
    const { text, hints } = extractHints(body);
    expect(hints).toEqual(["Which window does a major CAPA get?", "`timedelta(days=n)` adds days to a date."]);
    expect(text).toBe("One test per severity checks its due date.\n\n-> complete: on event python_test_passed");
  });

  it("leaves a step without hints alone", () => {
    expect(extractHints("Run `python triage.py`.")).toEqual({ text: "Run `python triage.py`.", hints: [] });
  });
});

describe("extractEarlierWork", () => {
  it("lifts the files a step builds on, with the lesson that checked each", () => {
    const body = "Write the ledger.\n\n**Earlier work.**\n- `qdesk/once.py` from drill-once\n\n**Hints.**\n- Use it.";
    const { text, work } = extractEarlierWork(body);
    expect(work).toEqual([{ path: "qdesk/once.py", chapterId: "drill-once" }]);
    expect(extractHints(text)).toEqual({ text: "Write the ledger.", hints: ["Use it."] });
  });
});
