import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import axe from "axe-core";

// React asks for this flag before it will run effects inside `act` outside a test framework's own setup.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom has no layout, canvas or scrolling; these keep components and axe from tripping over that.
HTMLCanvasElement.prototype.getContext = (() => null) as never;
Element.prototype.scrollIntoView = () => {};

/**
 * Mounts a component in jsdom and returns its container with an unmount function. Tests that call
 * it must run in the jsdom environment (`// @vitest-environment jsdom` at the top of the file).
 */
export async function mount(element: ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  return {
    container,
    /** Renders new props into the same root, so a test can watch a mounted node's text change. */
    rerender: async (next: ReactElement) => {
      await act(async () => root.render(next));
    },
    unmount: async () => {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

/**
 * The WCAG 2.x A and AA rules axe can judge in jsdom. `color-contrast` is left out because jsdom has
 * no layout or computed stylesheet colours to measure; the theme tokens are graded by `contrast.test.ts`
 * instead. `region` is left out because a single component is not a whole page with landmarks.
 * Frames are not entered: the only frame in the app is the Browser tab's page, which is the learner's
 * own program, and jsdom cannot run axe inside it; the frame element itself (its title) is still checked.
 */
export async function violations(container: HTMLElement): Promise<string[]> {
  const result = await axe.run(container, {
    iframes: false,
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
    rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
  });
  return result.violations.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(" ")).join(", ")})`);
}
