import { describe, it, expect } from "vitest";
import { analyzeFlow } from "./flowRunner";

const VALID = `---
name: my_first_flow
start: open
---

## open
Open the file.
-> check: on event main_rs_opened

## check
Run the check.
-> done: on event cargo_check_passed
-> fix: on event cargo_check_failed

## fix
Fix it.
-> check: on event cargo_check_rerun

## done
Done.
`;

describe("analyzeFlow — the learner-flow capstone runner", () => {
  it("parses a valid flow and traces its forward event path", async () => {
    const a = await analyzeFlow(VALID);
    expect(a).not.toBeNull();
    expect(a!.valid).toBe(true);
    expect(a!.start).toBe("open");
    expect(a!.nodeCount).toBe(4);
    expect(a!.terminals).toEqual(["done"]);
    expect(a!.portable).toBe(true);
    // start -> check (main_rs_opened) -> done (first event edge: cargo_check_passed)
    expect(a!.path).toEqual(["open", "check", "done"]);
  });

  it("returns a result (not null) for a syntax error", async () => {
    const a = await analyzeFlow("not a flow at all");
    expect(a).not.toBeNull();
    expect(a!.valid).toBe(false);
    expect(a!.error).toBeTruthy();
  });

  it("flags a non-portable flow (a semantic edge needs a model)", async () => {
    const semantic = `---
name: needs_model
start: a
---

## a
Work.
-> b: the learner sounds stuck

## b
Done.
`;
    const a = await analyzeFlow(semantic);
    expect(a!.valid).toBe(true);
    expect(a!.portable).toBe(false);
    expect(a!.violations!.length).toBeGreaterThan(0);
  });

  it("stops the trace at a terminal without an event edge", async () => {
    const a = await analyzeFlow("---\nname: t\nstart: a\n---\n\n## a\nJust the one step.\n");
    expect(a!.path).toEqual(["a"]);
    expect(a!.terminals).toEqual(["a"]);
  });
});
