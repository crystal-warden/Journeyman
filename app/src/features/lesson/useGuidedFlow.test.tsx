// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from "vitest";
import { mount } from "../../a11y/axeRender";
import { resetFlowKernelForTests } from "../../flows/kernelClient";
import { useGuidedFlow } from "./useGuidedFlow";

// A lesson that is already over at its first step, and one that is not: the learner finishes the first and clicks
// Next, and the second must never be drawn with the first one's "complete".
const DONE = `---
name: done_lesson
start: only
---

## only

**Nothing more to do.**
`;
const OPEN = `---
name: open_lesson
start: alpha
---

## alpha

**Work to do.**

-> omega: on event cargo_run_passed

## omega

**Done.**
`;

/** Lets the kernel's async answers land, rendering again until `ready` holds. */
async function settle(
  view: { rerender: (e: React.ReactElement) => Promise<void> },
  again: () => React.ReactElement,
  ready: () => boolean,
) {
  for (let i = 0; i < 100 && !ready(); i++) {
    await new Promise((r) => setTimeout(r, 30));
    await view.rerender(again());
  }
}

type Seen = { flow: string; complete: boolean; steps: number };

describe("a lesson's flow state belongs to that lesson", () => {
  beforeEach(() => resetFlowKernelForTests());

  it("does not draw the next lesson as complete, or with the last lesson's steps, while its graph loads", async () => {
    const seen: Seen[] = [];
    function Probe({ id, text }: { id: string; text: string }) {
      const flow = useGuidedFlow({ id, text });
      seen.push({ flow: id, complete: flow.isComplete, steps: flow.steps.length });
      return <p>{flow.isComplete ? "complete" : "open"}</p>;
    }
    const view = await mount(<Probe id="done" text={DONE} />);
    await settle(
      view,
      () => <Probe id="done" text={DONE} />,
      () => seen.at(-1)?.complete === true,
    );
    expect(seen.at(-1)).toMatchObject({ flow: "done", complete: true });

    seen.length = 0;
    await view.rerender(<Probe id="open" text={OPEN} />);
    await settle(
      view,
      () => <Probe id="open" text={OPEN} />,
      () => (seen.at(-1)?.steps ?? 0) > 0 && seen.at(-1)?.complete === false,
    );

    const forOpen = seen.filter((s) => s.flow === "open");
    expect(forOpen.length).toBeGreaterThan(1);
    expect(forOpen.some((s) => s.complete && s.steps === 1)).toBe(false);
    expect(forOpen[0]).toEqual({ flow: "open", complete: false, steps: 0 });
    expect(forOpen.at(-1)).toMatchObject({ complete: false });
    expect(forOpen.at(-1)!.steps).toBeGreaterThan(0);
    await view.unmount();
  });
});
