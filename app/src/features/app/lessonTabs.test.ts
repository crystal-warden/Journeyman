import { describe, it, expect } from "vitest";
import { tabsAfterLessonChange } from "./lessonTabs";

const base = {
  newLesson: "b",
  newLessonFiles: new Set<string>(),
  edited: new Set<string>(),
  dirty: new Set<string>(),
};

describe("tabsAfterLessonChange", () => {
  it("closes tabs an earlier lesson opened that hold nothing the learner wrote", () => {
    expect(
      tabsAfterLessonChange({ ...base, open: ["hello.py", "a.py", "b.py"], openedFor: { "a.py": "a", "b.py": "a" } }),
    ).toEqual([]);
  });
  it("keeps edited files, unsaved files, the entry file, the new lesson's files and tabs opened for the new lesson", () => {
    expect(
      tabsAfterLessonChange({
        ...base,
        open: ["hello.py", "mine.py", "typing.py", "brought.py", "now.py", "old.py"],
        openedFor: { "mine.py": "a", "typing.py": "a", "brought.py": "a", "now.py": "b", "old.py": "a" },
        edited: new Set(["mine.py"]),
        dirty: new Set(["typing.py"]),
        newLessonFiles: new Set(["brought.py"]),
        entry: "hello.py",
      }),
    ).toEqual(["hello.py", "mine.py", "typing.py", "brought.py", "now.py"]);
  });
});
