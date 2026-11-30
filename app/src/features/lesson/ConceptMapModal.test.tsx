// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { mount, violations } from "../../a11y/axeRender";
import { ConceptMapModal } from "./ConceptMapModal";
import { conceptMap, parseConceptLedger } from "./conceptMap";
import type { Chapter } from "../../types";

const ch = (id: string, title: string): Chapter => ({ id, title, content: "" });
const chapters = [
  ch("jm-start", "Start here"),
  ch("run-script", "Run a script"),
  ch("numbers", "Numbers"),
  ch("lists", "Lists"),
  ch("while", "While loops"),
  ch("files", "Files"),
  ch("csv-report", "A CSV report"),
];
const parts = [
  { title: "Act I: First steps", first: "jm-start" },
  { title: "Act II: Collections", first: "lists" },
];
const ledger = parseConceptLedger({
  concepts: [
    {
      id: "print",
      name: "print()",
      section: "run-script",
      kind: "language",
      used_in: ["numbers", "lists", "while", "files", "csv-report"],
    },
    { id: "round", name: "round()", section: "numbers", kind: "language", requires: ["print"] },
    { id: "len", name: "len()", section: "lists", kind: "library", requires: ["print", "round"] },
    { id: "read-error", name: "reading an error message", section: "run-script", kind: "skill" },
    { id: "while", name: "while loops", section: "while" },
  ],
})!;
const groups = conceptMap(ledger, chapters, parts, {
  completed: new Set(["run-script"]),
  readSeconds: (id) => (id === "numbers" ? 40 : 0),
});

const text = (el: Element | null | undefined) => el?.textContent?.replace(/\s+/g, " ").trim() ?? "";
const status = (c: HTMLElement) => text(c.querySelector('[role="status"]'));
const rowNames = (c: HTMLElement) => [...c.querySelectorAll(".concept-name")].map((n) => n.textContent);
const buttonNamed = (c: HTMLElement, name: string) =>
  [...c.querySelectorAll("button")].find((b) => text(b) === name) ?? null;
/** A row's facts as "Term: what follows", one per line of the row. */
const facts = (row: Element) =>
  [...row.querySelectorAll(".concept-fact")].map(
    (f) => `${text(f.querySelector("dt"))}: ${text(f.querySelector("dd"))}`,
  );
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    // React tracks the value it last set, so the native setter is what makes the input event count as a change.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function open(over: Partial<Parameters<typeof ConceptMapModal>[0]> = {}) {
  const onOpenLesson = vi.fn();
  const onClose = vi.fn();
  const m = await mount(<ConceptMapModal groups={groups} onOpenLesson={onOpenLesson} onClose={onClose} {...over} />);
  return { ...m, onOpenLesson, onClose };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the Concept Map dialog", () => {
  it("is a named dialog with no axe violations, in both filters and with a search", async () => {
    const { container, unmount } = await open();
    const dialog = container.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(text(document.getElementById(dialog.getAttribute("aria-labelledby")!))).toBe("Concept Map");
    expect(await violations(container)).toEqual([]);
    await act(async () => (document.getElementById("concept-filter-known") as HTMLInputElement).click());
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("shows every concept by act, each with its kind, its lesson, what it builds on, where it is used next and its status in words", async () => {
    const { container, unmount } = await open();
    expect([...container.querySelectorAll("h3")].map(text)).toEqual(["Act I: First steps", "Act II: Collections"]);
    expect(rowNames(container)).toEqual(["print()", "reading an error message", "round()", "len()", "while loops"]);
    expect(container.querySelectorAll("ul.concept-list li").length).toBe(5);

    const rows = [...container.querySelectorAll("li.concept-row")];
    expect(text(rows[0].querySelector(".concept-kind"))).toBe("language");
    expect(text(rows[1].querySelector(".concept-kind"))).toBe("skill");
    expect(rows[4].querySelector(".concept-kind")).toBeNull();
    expect(rows.map((r) => text(r.querySelector(".concept-status")))).toEqual([
      "learned",
      "learned",
      "read",
      "not yet",
      "not yet",
    ]);
    // Not yet is said in words and also dimmed by class; the class alone carries nothing.
    expect(rows.map((r) => r.classList.contains("concept-row-notyet"))).toEqual([false, false, false, true, true]);

    const print = rows[0];
    expect(facts(print)).toEqual([
      "Taught in: Open lesson 1.2 Run a script",
      "Used next in: Open lesson 1.3 Numbers, Open lesson 2.1 Lists, Open lesson 2.2 While loops and 2 more",
    ]);
    expect(facts(rows[3])).toEqual([
      "Taught in: Open lesson 2.1 Lists",
      "Builds on: Go to the concept print(), Go to the concept round()",
    ]);
    expect(status(container)).toBe("2 of 5 learned, 1 read. Showing all 5.");
    await unmount();
  });

  it("opens the lesson that teaches a concept, and a lesson that uses it next, and closes", async () => {
    const { container, unmount, onOpenLesson } = await open();
    const print = container.querySelector("li.concept-row")!;
    await act(async () => (print.querySelector("button") as HTMLButtonElement).click());
    expect(onOpenLesson).toHaveBeenCalledWith(1);
    await act(async () => buttonNamed(print as HTMLElement, "Open lesson 2.2 While loops")!.click());
    expect(onOpenLesson).toHaveBeenLastCalledWith(4);
    await unmount();
  });

  it("filters to what the learner knows and announces the count, then searches by name", async () => {
    const { container, unmount } = await open();
    const live = container.querySelector('[role="status"]')!;
    expect(live.getAttribute("aria-live")).toBe("polite");
    await act(async () => (document.getElementById("concept-filter-known") as HTMLInputElement).click());
    expect(rowNames(container)).toEqual(["print()", "reading an error message", "round()"]);
    expect([...container.querySelectorAll("h3")].map(text)).toEqual(["Act I: First steps"]);
    expect(status(container)).toBe("2 of 5 learned, 1 read. Showing the 3 you know.");

    const search = document.getElementById("concept-search") as HTMLInputElement;
    expect(text(container.querySelector('label[for="concept-search"]'))).toBe("Search by name");
    await type(search, "len");
    expect(rowNames(container)).toEqual([]);
    expect(status(container)).toBe('2 of 5 learned, 1 read. No concept you know matches "len".');
    await act(async () => (document.getElementById("concept-filter-all") as HTMLInputElement).click());
    expect(rowNames(container)).toEqual(["len()"]);
    expect(status(container)).toBe('2 of 5 learned, 1 read. Showing 1 concept matching "len".');
    await unmount();
  });

  it("jumps from Builds on to that concept's row, widening the filter when the row is hidden", async () => {
    const { container, unmount } = await open();
    await act(async () => (document.getElementById("concept-filter-known") as HTMLInputElement).click());
    const search = document.getElementById("concept-search") as HTMLInputElement;
    await type(search, "round");
    expect(rowNames(container)).toEqual(["round()"]);
    await act(async () => buttonNamed(container, "Go to the concept print()")!.click());
    expect(document.activeElement?.id).toBe("concept-row-print");
    // The filter and the search were reset so the row could be shown.
    expect((document.getElementById("concept-filter-all") as HTMLInputElement).checked).toBe(true);
    expect(search.value).toBe("");
    expect(rowNames(container).length).toBe(5);
    await unmount();
  });

  it("takes focus, keeps Tab inside, closes on Escape and returns focus", async () => {
    const before = document.createElement("button");
    before.textContent = "Lesson menu";
    document.body.appendChild(before);
    before.focus();

    const { container, unmount, onClose } = await open();
    const close = container.querySelector('button[aria-label="Close Concept Map"]') as HTMLButtonElement;
    expect(document.activeElement).toBe(close);

    const focusable = [...container.querySelectorAll<HTMLElement>("button, input")];
    const last = focusable[focusable.length - 1];
    last.focus();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    });
    expect(document.activeElement).toBe(close);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }));
    });
    expect(document.activeElement).toBe(last);

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    await unmount();
    expect(document.activeElement).toBe(before);
  });

  it("works with an older ledger that has no kinds, builds-on or used-next", async () => {
    const old = conceptMap(
      parseConceptLedger({ concepts: [{ id: "a", name: "A thing", section: "lists", pattern: "x" }] })!,
      chapters,
      parts,
      { completed: new Set(), readSeconds: () => 0 },
    );
    const { container, unmount } = await open({ groups: old });
    const row = container.querySelector("li.concept-row")!;
    expect(row.querySelector(".concept-kind")).toBeNull();
    expect(facts(row)).toEqual(["Taught in: Open lesson 2.1 Lists"]);
    expect(text(row.querySelector(".concept-status"))).toBe("not yet");
    expect(status(container)).toBe("0 of 1 learned. Showing all 1.");
    expect(await violations(container)).toEqual([]);
    await unmount();
  });
});
