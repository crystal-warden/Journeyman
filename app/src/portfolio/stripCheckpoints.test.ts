import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain .mjs helper, typed only where consumed
import { listsCheckpoints, withoutCheckpoints } from "../../scripts/lib/stripCheckpoints.mjs";

const index = {
  format: "journeyman-portfolio/1",
  lessons: { "jm-start": [{ path: "hello.py", source: "portfolio/files/act1/hello.py", mode: "starter" }] },
  retired: { "jm-start": ["gates/test_morning.py"] },
  checkpoints: {
    act1: {
      title: "Act I",
      files: [{ path: "morning.py", source: "portfolio/reference/act1/morning.py", mode: "reference" }],
    },
  },
};

describe("a release build's portfolio index", () => {
  it("lists no checkpoint, and keeps every lesson's files and retired tests", () => {
    expect(listsCheckpoints(index)).toBe(true);
    const stripped = withoutCheckpoints(index);
    expect(stripped.checkpoints).toEqual({});
    expect(stripped.lessons).toEqual(index.lessons);
    expect(stripped.retired).toEqual(index.retired);
    expect(listsCheckpoints(stripped)).toBe(false);
  });

  it("leaves the input as it was", () => {
    withoutCheckpoints(index);
    expect(Object.keys(index.checkpoints)).toEqual(["act1"]);
  });
});
