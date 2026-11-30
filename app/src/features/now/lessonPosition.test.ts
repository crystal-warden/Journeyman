import { describe, expect, it } from "vitest";
import { lessonPosition } from "./lessonPosition";
import type { FlowStep } from "../../flows/guidedFlow";

const step = (id: string, over: Partial<FlowStep> = {}) =>
  ({
    id,
    title: id,
    body: "",
    awaiting: ["python_test_passed"],
    main: true,
    current: false,
    visited: false,
    ...over,
  }) as unknown as FlowStep;

describe("the lesson's position, as the panel and the breadcrumb both count it", () => {
  it("counts the main path that waits for something, not every step in the lesson", () => {
    // Six steps in the document, three of them requirements: "Step 1 of 3", never "1 of 6".
    const steps = [
      step("brief", { current: true }),
      step("call"),
      step("serve"),
      step("read_error", { main: false }),
      step("read_error_call", { main: false }),
      step("complete", { awaiting: [] }),
    ];
    expect(lessonPosition(steps, false)).toMatchObject({ at: 1, of: 3 });
  });

  it("stays on the requirement a recovery step returns to", () => {
    const steps = [
      step("brief", { visited: true }),
      step("call"),
      step("read_error", { main: false, current: true, returnsTo: "call" } as Partial<FlowStep>),
    ];
    expect(lessonPosition(steps, false)).toMatchObject({ at: 2 });
  });
});
