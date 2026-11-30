import { describe, expect, it } from "vitest";
import { mergeFlowProgress } from "./flowProgress";

describe("merging imported lesson progress", () => {
  it("skips an imported entry of the wrong shape instead of throwing", () => {
    const local = { a: { current: "brief", visited: ["brief"], docHash: "h1" } };
    const imported = {
      a: null,
      b: { current: 3 },
      c: { current: "write", visited: ["brief", "write"], docHash: "h2" },
    };
    const merged = mergeFlowProgress(local, imported as never);
    expect(merged.a).toEqual(local.a);
    expect(merged.b).toBeUndefined();
    expect(merged.c).toEqual(imported.c);
  });
});
