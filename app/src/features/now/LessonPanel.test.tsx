import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { LessonPanel } from "./LessonPanel";
import { returnTarget, stepsFor } from "../../flows/guidedFlow";
import type { KernelGraph } from "../../flows/kernelClient";

const on = (target: string, eventName: string) => ({
  target,
  condition: `on event ${eventName}`,
  isEvent: true,
  eventName,
  isError: false,
  isDeterministic: false,
});
const passAll = "python_test_passed@test_a+test_b";

// The shape every Python lesson now has: each requirement reads its own failure, whose rerun returns to it.
const graph: KernelGraph = {
  name: "lesson",
  start: "brief",
  nodes: {
    brief: {
      instruction: "**Find the night**",
      edges: [
        on("zone", "python_test_passed@test_a"),
        on("complete", passAll),
        on("read_error_brief", "python_test_failed"),
      ],
    },
    zone: {
      instruction: "**Refuse a bare time**",
      edges: [on("complete", passAll), on("read_error", "python_test_failed")],
    },
    read_error_brief: {
      instruction: "**Read the failure**",
      edges: [on("brief", "python_test_rerun"), on("complete", passAll)],
    },
    read_error: {
      instruction: "**Read the failure**",
      edges: [on("zone", "python_test_rerun"), on("complete", passAll)],
    },
    complete: { instruction: "Done.", edges: [] },
  },
};

function render(current: string, visited: string[]): string {
  const html = renderToString(
    <LessonPanel
      lessonTitle="1.1 Nights"
      steps={stepsFor(graph, current, visited)}
      awaiting={[]}
      complete={false}
      toolchain={null}
      programRunning={false}
      onRun={() => undefined}
      onShowQuestions={() => undefined}
      onRestart={() => undefined}
      next={null}
    />,
  );
  return html.replace(/<!-- -->/g, "");
}

/** The `<li>` of one step, as rendered. */
function item(html: string, id: string): string {
  const m = html.match(new RegExp(`<li[^>]*data-qa="lesson-step-${id}"[\\s\\S]*?</li>`));
  expect(m, `step ${id} is listed`).not.toBeNull();
  return m![0];
}

describe("a recovery step's requirement", () => {
  it("is found from the rerun edge, or from the read_error_<id> name", () => {
    expect(returnTarget(graph, "read_error_brief")).toBe("brief");
    expect(returnTarget(graph, "read_error")).toBe("zone");
    expect(returnTarget(graph, "zone")).toBeNull();
    const named: KernelGraph = {
      ...graph,
      nodes: { ...graph.nodes, read_error_zone: { instruction: "", edges: [on("complete", passAll)] } },
    };
    expect(returnTarget(named, "read_error_zone")).toBe("zone");
  });

  it("shows as current, not done, while its error step is showing", () => {
    // The first requirement failed: the flow sits on read_error_brief, having visited brief.
    let html = render("read_error_brief", ["brief", "read_error_brief"]);
    expect(item(html, "brief")).toContain("lesson-step-current");
    expect(item(html, "brief")).not.toContain("lesson-step-done");
    expect(item(html, "brief")).not.toContain("✓");
    expect(item(html, "brief")).toContain("→");
    expect(html).toContain("Step 1 of");
    // The last requirement's plain read_error returns to it the same way; the first, passed, stays ticked.
    html = render("read_error", ["brief", "zone", "read_error"]);
    expect(item(html, "zone")).not.toContain("lesson-step-done");
    expect(item(html, "zone")).toContain("→");
    expect(item(html, "brief")).toContain("lesson-step-done");
    // Back on the requirement after the rerun, the earlier detour reads as taken and the requirement as current.
    html = render("zone", ["brief", "zone", "read_error"]);
    expect(item(html, "zone")).toContain("lesson-step-current");
    expect(item(html, "read_error")).toContain("lesson-step-done");
  });
});
