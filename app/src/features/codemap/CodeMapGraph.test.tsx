// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { act } from "react";
import { mount, violations } from "../../a11y/axeRender";
import { CodeMapGraph } from "./CodeMapGraph";
import { COLUMN_MAX, foldSites } from "./graphModel";
import { CodeMapPanel } from "./CodeMapPanel";
import type { WhereAnswer } from "./codemap";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const answer: WhereAnswer = {
  query: "disposition",
  symbol: "qdesk.rules.disposition",
  matches: [],
  defined: [{ file: "qdesk/rules.py", line: 4, name: "function" }],
  calledFrom: [
    { file: "qdesk/triage.py", line: 9, name: "qdesk.triage.main", certainty: "semantic" },
    {
      file: "qdesk/triage.py",
      line: 14,
      name: "qdesk.triage.main",
      certainty: "heuristic",
      note: "two classes define it",
    },
  ],
  testedBy: [{ file: "gates/test_rules.py", line: 6, name: "test_rules.test_gate_hold", certainty: "semantic" }],
  calls: [
    { file: "qdesk/rules.py", line: 6, name: "qdesk.rules.over_limit", certainty: "semantic" },
    {
      file: "qdesk/rules.py",
      line: 8,
      name: "handler(record)",
      certainty: "unknown",
      note: "a name looked up at run time",
    },
  ],
  importedBy: [],
  readAt: [],
};

describe("the code map graph", () => {
  it("folds a name's sites into one node, as sure as its least sure site", () => {
    const [main] = foldSites(answer.calledFrom);
    expect(main).toMatchObject({
      name: "qdesk.triage.main",
      sites: 2,
      certainty: "heuristic",
      note: "two classes define it",
    });
  });

  it("draws callers and tests on the left and calls on the right, each saying how sure it is in words", async () => {
    const { container, unmount } = await mount(<CodeMapGraph answer={answer} onAsk={() => {}} onOpen={() => {}} />);
    const label = (qa: string) =>
      [...container.querySelectorAll(`[data-qa="${qa}"]`)].map((n) => n.getAttribute("aria-label"));
    expect(label("codemap-graph-caller")).toEqual([
      "qdesk.triage.main, calls it, likely, 2 places. two classes define it. Show its map.",
      "test_rules.test_gate_hold, a test that calls it, certain. Show its map.",
    ]);
    expect(label("codemap-graph-callee")[0]).toBe("qdesk.rules.over_limit, it calls this, certain. Show its map.");
    expect(container.querySelector('[data-qa="codemap-graph"]')?.getAttribute("aria-label")).toBe(
      "Graph for qdesk.rules.disposition: 2 callers on the left, 2 calls on the right.",
    );
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("walks to a node by keyboard or click, and the middle opens the definition", async () => {
    const onAsk = vi.fn();
    const onOpen = vi.fn();
    const { container, unmount } = await mount(<CodeMapGraph answer={answer} onAsk={onAsk} onOpen={onOpen} />);
    const callee = container.querySelector('[data-qa="codemap-graph-callee"]') as SVGGElement;
    await act(async () => {
      callee.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onAsk).toHaveBeenCalledWith("qdesk.rules.over_limit");
    const focus = container.querySelector('[data-qa="codemap-graph-focus"]') as SVGGElement;
    await act(async () => {
      focus.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(onOpen).toHaveBeenCalledWith("qdesk/rules.py", 4);
    await unmount();
  });

  it("shows a call it can't tell the target of, but offers no map for it", async () => {
    const { container, unmount } = await mount(<CodeMapGraph answer={answer} onAsk={() => {}} onOpen={() => {}} />);
    const unknown = container.querySelectorAll('[data-qa="codemap-graph-callee"]')[1];
    expect(unknown.getAttribute("role")).toBe("img");
    expect(unknown.getAttribute("tabindex")).toBeNull();
    expect(unknown.getAttribute("aria-label")).toBe(
      "handler(record), it calls this, can't tell. a name looked up at run time.",
    );
    await unmount();
  });

  it("counts the callers past a column's room and points to the list", async () => {
    const many = {
      ...answer,
      testedBy: [],
      calledFrom: Array.from({ length: COLUMN_MAX + 3 }, (_, i) => ({
        file: "a.py",
        line: i + 1,
        name: `a.f${i}`,
        certainty: "semantic" as const,
      })),
    };
    const { container, unmount } = await mount(<CodeMapGraph answer={many} onAsk={() => {}} onOpen={() => {}} />);
    expect(container.querySelectorAll('[data-qa="codemap-graph-caller"]')).toHaveLength(COLUMN_MAX);
    expect(container.textContent).toContain("and 3 more in the list");
    await unmount();
  });

  it("the panel shows an answer as lists or as the graph, and keeps the choice", async () => {
    localStorage.clear();
    invoke.mockResolvedValue({ stdout: JSON.stringify(answer), stderr: "", success: true });
    const { container, unmount } = await mount(
      <CodeMapPanel toolchain={{ commands: [{ name: "codemap" }] } as never} visible onOpen={() => {}} />,
    );
    const form = container.querySelector("form") as HTMLFormElement;
    const input = container.querySelector('[data-qa="codemap-query"]') as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "disposition");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('[data-qa="codemap-graph"]')).toBeNull();
    expect(container.textContent).toContain("Called from (2)");
    const graph = container.querySelector('[data-qa="codemap-view-graph"]') as HTMLButtonElement;
    await act(async () => {
      graph.click();
    });
    expect(graph.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector('[data-qa="codemap-graph"]')).not.toBeNull();
    expect(container.textContent).not.toContain("Called from (2)");
    expect(localStorage.getItem("journeyman.codemap.view")).toBe("graph");
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("Session changes lists what changed in order, and a changed name shows its map", async () => {
    const session = {
      session: 1,
      started: 1793332619,
      ended: 1793332680,
      most_churn: "defects.py",
      changed: [
        ["defects.rate_of", 3],
        ["report.summary", 4],
        ["defects.scrap_cost", 5],
      ],
      renamed: [["defects.defect_rate", "defects.rate_of", 3]],
      created_unsaved: ["defects.scrap_cost"],
      events: [
        {
          event: 1,
          kind: "indexed",
          file: "defects.py",
          at: 1793332619,
          change: false,
          words: "defects.py read for the first time",
        },
        {
          event: 3,
          kind: "saved",
          file: "defects.py",
          at: 1793332640,
          change: true,
          words: "defects.py on disk: renamed defects.defect_rate to defects.rate_of",
        },
        {
          event: 4,
          kind: "dependent",
          file: "report.py",
          at: 1793332641,
          change: true,
          words: "report.py read again after a save: changed what report.summary calls or reads",
        },
      ],
    };
    invoke.mockReset();
    invoke.mockResolvedValueOnce({ stdout: JSON.stringify({ sessions: [session] }), stderr: "", success: true });
    invoke.mockResolvedValue({ stdout: JSON.stringify(answer), stderr: "", success: true });
    const { container, unmount } = await mount(
      <CodeMapPanel toolchain={{ commands: [{ name: "codemap" }] } as never} visible onOpen={() => {}} />,
    );
    await act(async () => {
      (container.querySelector('[data-qa="codemap-changes"]') as HTMLButtonElement).click();
    });
    expect(invoke).toHaveBeenCalledWith("run_toolchain", expect.objectContaining({ args: ["--json", "timeline"] }));
    const text = container.querySelector('[data-qa="codemap-timeline"]')?.textContent ?? "";
    expect(text).toContain("Changed, in order (3)");
    expect(text).toContain("renamed from defects.defect_rate");
    expect(text).toContain("written in the editor, not saved");
    expect(text).toContain("What happened (2)");
    expect(text).not.toContain("read for the first time");
    expect(container.querySelector('[role="status"]')?.textContent).toBe("This session: 3 names changed.");
    expect(await violations(container)).toEqual([]);
    await act(async () => {
      (container.querySelector('[aria-label="report.summary, show its map"]') as HTMLButtonElement).click();
    });
    expect(invoke).toHaveBeenLastCalledWith(
      "run_toolchain",
      expect.objectContaining({ args: ["--json", "where", "report.summary"] }),
    );
    expect(container.querySelector('[data-qa="codemap-timeline"]')).toBeNull();
    await unmount();
  });
});
