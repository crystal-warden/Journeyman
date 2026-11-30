import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { DebugPanel, type DebugPanelProps } from "./DebugPanel";
import { debugStatusText } from "./debugStatus";

const noop = () => {};
const props: DebugPanelProps = {
  active: true,
  debugStopped: { thread_id: 1, reason: "breakpoint", file: "qdesk/report.py", line: 4 },
  stackFrames: [
    { id: 1, name: "tally", file: "qdesk/report.py", line: 4 },
    { id: 2, name: "<module>", file: "desk.py", line: 9 },
  ],
  scopes: [],
  variables: [
    { name: "units", value: "[2, 3]", type: "list", variables_reference: 5 },
    { name: "n", value: "2", type: "int", variables_reference: 0 },
  ],
  selectedFrameId: 1,
  onSelectFrame: noop,
  onContinue: noop,
  onStepOver: noop,
  onStepInto: noop,
  onStepOut: noop,
  onStop: noop,
  onExpandVariable: async () => [],
  onMapFrame: noop,
};

describe("the Debug panel, for a keyboard and a screen reader", () => {
  const html = renderToString(<DebugPanel {...props} />);

  it("makes every stack frame a button, the selected one marked current", () => {
    expect(html).toMatch(/<button[^>]*class="debug-frame-select"[^>]*aria-current="true"[^>]*>tally/);
    expect(html.match(/class="debug-frame-select"/g)).toHaveLength(2);
    expect(html).not.toMatch(/<li[^>]*onclick/i);
  });

  it("expands a value with a button that says what it opens and whether it is open", () => {
    expect(html).toMatch(/<button[^>]*class="debug-expander"[^>]*aria-expanded="false"[^>]*aria-label="Expand units"/);
    expect(html.match(/class="debug-expander"/g)).toHaveLength(1);
  });

  it("announces where the program paused, and why", () => {
    expect(html).toMatch(/role="status"[^>]*>Paused at report.py line 4, on a breakpoint\./);
    expect(
      debugStatusText({
        thread_id: 1,
        reason: "exception",
        description: "KeyError: 'vendor_id'",
        file: "lots.py",
        line: 2,
      }),
    ).toBe("Paused at lots.py line 2, on an uncaught exception: KeyError: 'vendor_id'.");
    expect(debugStatusText(null)).toBe("Running…");
  });

  it("uses headings for its sections and promises no shortcut it does not have", () => {
    for (const h of ["Call Stack", "Variables"]) expect(html).toContain(`>${h}</h3>`);
    expect(html).not.toMatch(/F5|F10|F11|Alt\+/);
  });

  it("takes its colours from the theme, never a hard-coded value", () => {
    expect(html).not.toMatch(/#[0-9a-fA-F]{6}/);
  });
});
