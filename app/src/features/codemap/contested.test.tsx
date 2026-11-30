// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act } from "react";
import { mount, violations } from "../../a11y/axeRender";
import { CodeMapPanel } from "./CodeMapPanel";
import { CodeMapGraph } from "./CodeMapGraph";
import { changeWords, eventWithoutCertainty, whyWords } from "./contested";
import { foldSites } from "./graphModel";
import type { CertaintyChange, TimelineSession, WhereAnswer } from "./codemap";
// Real answers of the pack's codemap (the vendored contextcloud), on two files where a checker with
// recorded answers names payments.refund at the call orders.py:6, which the map is sure reaches payments.charge, as
// the code map's own tests do; and the session that made it: contested, a patch elsewhere, the patch gone, and back.
import charge from "./__fixtures__/contested_where_charge.json";
import refund from "./__fixtures__/contested_where_refund.json";
import checkout from "./__fixtures__/contested_where_checkout.json";
import session from "./__fixtures__/contested_session.json";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const answered = (value: unknown) => ({ stdout: JSON.stringify(value), stderr: "", success: true });

async function askPanel(answer: unknown, onOpen = vi.fn()) {
  invoke.mockResolvedValue(answered(answer));
  const view = await mount(
    <CodeMapPanel toolchain={{ commands: [{ name: "codemap" }] } as never} visible onOpen={onOpen} />,
  );
  const form = view.container.querySelector("form") as HTMLFormElement;
  const input = view.container.querySelector('[data-qa="codemap-query"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "x");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  return { ...view, onOpen };
}

const button = (root: Element, text: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent === text) as HTMLButtonElement;

describe("a contested call in the code map", () => {
  beforeEach(() => {
    invoke.mockReset();
    try {
      localStorage.clear();
    } catch {
      /* no storage */
    }
  });

  it("the list says contested in words, with both answers and the line to open", async () => {
    const { container, unmount, onOpen } = await askPanel(charge);
    const contest = container.querySelector('[data-qa="codemap-contest"]') as HTMLElement;
    const row = contest.closest("li") as HTMLElement;
    expect(row.querySelector(".codemap-certainty")?.textContent).toBe("contested");
    expect(contest.textContent).toContain("The map is sure this call reaches payments.charge.");
    expect(contest.textContent).toContain(
      "Pyrefly, a second checker, says it reaches payments.refund at payments.py:5.",
    );
    expect(contest.textContent).toContain("To settle it, open orders.py:6 and follow the call yourself.");
    // the checks that made the map sure, folded away, in plain words
    expect(contest.querySelector("summary")?.textContent).toBe("Why the map is sure");
    const why = [...contest.querySelectorAll("details li")].map((li) => li.textContent);
    expect(why[0]).toBe("`charge` here names payments.charge");
    expect(why).toContain("payments.charge has one definition in your code");
    expect(why.join(" ")).not.toMatch(/Jedi|rebound:|repository/);
    expect(container.textContent).not.toContain("with certainty, and Pyrefly"); // the engine's own note, never shown
    await act(async () => {
      button(contest, "orders.py:6").click();
    });
    expect(onOpen).toHaveBeenLastCalledWith("orders.py", 6);
    await act(async () => {
      button(contest, "payments.py:5").click();
    });
    expect(onOpen).toHaveBeenLastCalledWith("payments.py", 5);
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "Map for payments.charge. Defined at 1, called from 1, calls 0. 1 call is contested.",
    );
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("lists apart the calls a second checker says reach the name, and the contested calls a function makes", async () => {
    let view = await askPanel(refund);
    expect(view.container.textContent).toContain("A second checker says these call it too (1)");
    expect(view.container.querySelector('[data-qa="codemap-contest"]')?.textContent).toContain(
      "The map is sure this call reaches payments.charge.",
    );
    await view.unmount();
    view = await askPanel(checkout);
    const calls = [...view.container.querySelectorAll("section")].find((s) =>
      s.querySelector("h4")?.textContent?.startsWith("Calls"),
    )!;
    expect(calls.querySelector(".codemap-contested")?.textContent).toBe("contested");
    expect(await violations(view.container)).toEqual([]);
    await view.unmount();
  });

  it("the graph puts the word in the box and the label, and spells the call out under it", async () => {
    const onOpen = vi.fn();
    const { container, unmount } = await mount(
      <CodeMapGraph answer={charge as WhereAnswer} onAsk={() => {}} onOpen={onOpen} />,
    );
    const caller = container.querySelector('[data-qa="codemap-graph-caller"]') as SVGGElement;
    expect(caller.querySelector("text")?.textContent).toMatch(/^contested /);
    expect(caller.getAttribute("aria-label")).toBe(
      "orders.checkout, calls it, contested. The map is sure this call reaches payments.charge. Pyrefly, a second checker, " +
        "says it reaches payments.refund at payments.py:5. To settle it, open orders.py:6 and follow the call yourself. Show its map.",
    );
    expect(container.querySelector("path.codemap-graph-contested")).not.toBeNull();
    expect(container.querySelector(".codemap-graph-legend")?.textContent).toContain(
      "contested, a second checker names another function",
    );
    const below = container.querySelector('[data-qa="codemap-graph-contested"]') as HTMLElement;
    expect(below.querySelector("h4")?.textContent).toBe("Contested calls (1)");
    await act(async () => {
      button(below, "orders.py:6").click();
    });
    expect(onOpen).toHaveBeenCalledWith("orders.py", 6);
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("a line less sure than certain is not called contested, though one of its sites is", () => {
    const sites = [
      {
        file: "a.py",
        line: 1,
        name: "a.f",
        certainty: "semantic" as const,
        contested: charge.calledFrom[0].contested as never,
      },
      { file: "a.py", line: 2, name: "a.f", certainty: "unknown" as const, note: "patched" },
    ];
    expect(foldSites(sites)[0]).toEqual({
      name: "a.f",
      certainty: "unknown",
      sites: 2,
      file: "a.py",
      line: 1,
      test: false,
      note: "patched",
    });
    expect(foldSites(sites.slice(0, 1))[0].contested?.trace).toBe("orders.py:6");
  });
});

describe("certainty changes in Session changes", () => {
  beforeEach(() => invoke.mockReset());
  const moved = session.certainty_changed as CertaintyChange[];

  it("says each change in plain words, contests in the app's own", () => {
    expect(moved.map(changeWords)).toEqual([
      "orders.checkout's call to payments.charge is now contested. Pyrefly, a second checker, says it reaches payments.refund, and the map is still sure it reaches payments.charge.",
      "orders.checkout's call to payments.charge went from certain to can't tell: charge is patched at patch.py:8 (after a change in patch.py)",
      "orders.checkout's call to payments.charge went from can't tell to certain: charge was patched at patch.py:8, and no longer is (after a change in patch.py)",
      "orders.checkout's call to payments.charge is no longer contested. Pyrefly had said it reaches payments.refund.",
      "orders.checkout's call to payments.charge is now contested. Pyrefly, a second checker, says it reaches payments.refund, and the map is still sure it reaches payments.charge.",
    ]);
    const after = { ...moved[0], words: `${moved[0].words} (after a change in patch.py)` };
    expect(changeWords(after)).toMatch(/ This followed a change in patch\.py\.$/);
  });

  it("an event's sentence leaves out the changes listed apart", () => {
    const words =
      "report.py on disk: added report.total; report.summary's call to defects.rate_of went from certain to can't tell: x";
    const change = {
      ...moved[1],
      words: "report.summary's call to defects.rate_of went from certain to can't tell: x",
    };
    expect(eventWithoutCertainty(words, [change])).toBe("report.py on disk: added report.total");
  });

  it("lists them with the call to open, and opens it where the map places it", async () => {
    const onOpen = vi.fn();
    invoke.mockResolvedValueOnce(answered({ sessions: [session] }));
    const { container, unmount } = await mount(
      <CodeMapPanel toolchain={{ commands: [{ name: "codemap" }] } as never} visible onOpen={onOpen} />,
    );
    await act(async () => {
      (container.querySelector('[data-qa="codemap-changes"]') as HTMLButtonElement).click();
    });
    const section = container.querySelector('[data-qa="codemap-certainty-changes"]') as HTMLElement;
    expect(section.querySelector("h4")?.textContent).toBe("How sure the map is (5)");
    expect(section.textContent).toContain(
      "Certainty changes: 1 call became less certain, 1 more certain, 2 calls became contested, 1 no longer contested.",
    );
    const items = [...section.querySelectorAll("li")];
    expect(items[0].querySelector(".codemap-certainty")?.textContent).toBe("contested");
    expect(items[3].querySelector(".codemap-certainty")?.textContent).toBe("no longer contested");
    expect(items[1].textContent).toContain("went from certain to can't tell: charge is patched at patch.py:8");
    expect(container.textContent).not.toContain("answer stays certain"); // the engine's own words, never shown
    expect(container.querySelector('[role="status"]')?.textContent).toBe(
      "This session: 2 names changed. How sure the map is changed 5 times.",
    );
    expect(await violations(container)).toEqual([]);
    // the call: its file is a button, and the map of the function it reaches says on which line it is
    invoke.mockResolvedValueOnce(answered(charge));
    const call = items[0].querySelector('[data-qa="codemap-certainty-call"]') as HTMLButtonElement;
    expect(call.textContent).toBe("orders.py");
    expect(call.getAttribute("aria-label")).toBe("Open the call to payments.charge in orders.py");
    await act(async () => {
      call.click();
    });
    expect(invoke).toHaveBeenLastCalledWith(
      "run_toolchain",
      expect.objectContaining({ args: ["--json", "where", "payments.charge"] }),
    );
    expect(onOpen).toHaveBeenCalledWith("orders.py", 6);
    await unmount();
  });

  it("shows the map when it no longer places the call, and an older log without certainty changes reads as before", async () => {
    const old: TimelineSession = {
      ...(session as unknown as TimelineSession),
      certainty_changed: undefined,
      certainty_words: undefined,
    };
    invoke.mockResolvedValueOnce(answered({ sessions: [old] }));
    let view = await mount(
      <CodeMapPanel toolchain={{ commands: [{ name: "codemap" }] } as never} visible onOpen={() => {}} />,
    );
    await act(async () => {
      (view.container.querySelector('[data-qa="codemap-changes"]') as HTMLButtonElement).click();
    });
    expect(view.container.querySelector('[data-qa="codemap-certainty-changes"]')).toBeNull();
    await view.unmount();

    const onOpen = vi.fn();
    invoke.mockResolvedValueOnce(answered({ sessions: [session] }));
    view = await mount(
      <CodeMapPanel toolchain={{ commands: [{ name: "codemap" }] } as never} visible onOpen={onOpen} />,
    );
    await act(async () => {
      (view.container.querySelector('[data-qa="codemap-changes"]') as HTMLButtonElement).click();
    });
    invoke.mockResolvedValueOnce(answered({ ...charge, calledFrom: [] }));
    await act(async () => {
      (view.container.querySelector('[data-qa="codemap-certainty-call"]') as HTMLButtonElement).click();
    });
    expect(onOpen).not.toHaveBeenCalled();
    expect(view.container.querySelector(".codemap-symbol code")?.textContent).toBe("payments.charge");
    await view.unmount();
  });
});

describe("why the map is sure", () => {
  it("keeps a reason it does not know as it is", () => {
    expect(whyWords(["something new"])).toEqual(["something new"]);
  });
});
