import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { changedText, changedVariables } from "./debugStatus";
import { DebugVariables } from "./DebugPanel";

const at = (frame: string, values: Record<string, string>) => ({ frame, values });

describe("what changed on the last step", () => {
  it("names the variables whose value changed, and one that is new", () => {
    const changed = changedVariables(
      at("desk.py:tally", { total: "3", n: "1", units: "[2, 1]" }),
      at("desk.py:tally", { total: "5", n: "2", units: "[2, 1]", i: "0" }),
    );
    expect([...changed].sort()).toEqual(["i", "n", "total"]);
    expect(changedText(new Set(["total", "n"]))).toBe(" Changed: total, n.");
  });

  it("marks nothing at the first pause or in another frame", () => {
    expect(changedVariables(null, at("desk.py:tally", { total: "3" })).size).toBe(0);
    expect(changedVariables(at("desk.py:<module>", { total: "3" }), at("desk.py:tally", { total: "5" })).size).toBe(0);
    expect(changedText(new Set())).toBe("");
  });

  it("highlights a changed value and says so to a screen reader", () => {
    const html = renderToString(
      <DebugVariables
        variables={[
          { name: "total", value: "5", type: "int", variables_reference: 0 },
          { name: "units", value: "[2, 3]", type: "list", variables_reference: 0 },
        ]}
        expandedVars={{}}
        loadingVar={null}
        toggleExpand={() => {}}
        changed={new Set(["total"])}
      />,
    );
    expect(html).toMatch(/<li class="debug-var debug-var-changed"[^>]*>.*total.*changed on the last step/);
    expect(html.match(/class="debug-var debug-var-changed"/g)).toHaveLength(1);
  });
});
