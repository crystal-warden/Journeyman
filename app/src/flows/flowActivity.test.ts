import { describe, expect, it } from "vitest";
import { flowActivity, progressIdentity } from "./flowProgress";

const lesson = (head: string) => `---\nname: lib-csv\nstart: brief\n${head}---\n\n## brief\ntext\n`;

describe("a lesson's declared activity", () => {
  it("is read from the front matter", () => {
    expect(flowActivity(lesson("activity: 2\n"))).toBe("2");
    expect(flowActivity(lesson(""))).toBeNull();
    expect(flowActivity("## brief\nno front matter\n")).toBeNull();
  });

  it("keys the learner's place, so rewording the text keeps it and a new activity reopens the lesson", () => {
    expect(progressIdentity(lesson("activity: 1\n"), "hash-a")).toBe("activity:1");
    expect(progressIdentity(lesson("activity: 1\n") + "reworded", "hash-b")).toBe("activity:1");
    expect(progressIdentity(lesson("activity: 2\n"), "hash-a")).toBe("activity:2");
  });

  it("falls back to the text's hash for a lesson that declares none", () => {
    expect(progressIdentity(lesson(""), "hash-a")).toBe("hash-a");
  });
});
