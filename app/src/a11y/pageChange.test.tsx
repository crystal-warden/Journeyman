// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, useEffect, useState } from "react";
import { mount } from "./axeRender";
import { ReaderPanel } from "../features/reader/ReaderPanel";
import { markKeyboardPageChange } from "../features/reader/keyboardPageChange";
import type { Chapter, ReaderTab } from "../types";
import appSrc from "../App.tsx?raw";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.reject(new Error("no backend"))) }));

const chapters: Chapter[] = [
  { id: "c1", title: "Whetting Your Appetite", content: "<p>One.</p>" },
  { id: "c2", title: "Using the Interpreter", content: "<p>Two.</p>" },
  { id: "c3", title: "An Informal Introduction", content: "<p>Three.</p>" },
];

/** The reader as App holds it, plus a text field outside it standing in for the editor and the terminal. */
let goTo: (i: number) => void = () => {};
function Window({ expose }: { expose: (go: (i: number) => void) => void }) {
  const [index, setIndex] = useState(0);
  const [tab, setTab] = useState<ReaderTab>("reader");
  useEffect(() => expose(setIndex), [expose]);
  return (
    <>
      <input aria-label="Editor stand-in" data-qa="outside" />
      <ReaderPanel
        chapters={chapters}
        activeChapterIndex={index}
        setActiveChapterIndex={setIndex}
        readerTab={tab}
        setReaderTab={setTab}
        lessonNotice={null}
        packNotice={null}
      />
    </>
  );
}

const q = <T extends Element>(c: HTMLElement, sel: string) => c.querySelector<T>(sel)!;
const announced = (c: HTMLElement) => q(c, '[data-qa="page-announcer"]').textContent;
const title = (c: HTMLElement) => q<HTMLElement>(c, '[data-qa="reading-title"]');
const next = (c: HTMLElement) => q<HTMLButtonElement>(c, 'button[aria-label="Next chapter"]');

describe("a page change", () => {
  let app: Awaited<ReturnType<typeof mount>> | null = null;
  afterEach(async () => {
    await app?.unmount();
    app = null;
  });

  it("says nothing as the reader first opens, from a polite status that is always there", async () => {
    app = await mount(
      <Window
        expose={(go) => {
          goTo = go;
        }}
      />,
    );
    const region = q(app.container, '[data-qa="page-announcer"]');
    expect(region.getAttribute("role")).toBe("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.textContent).toBe("");
  });

  it("announces the new page's title once when Next is clicked, and leaves focus alone", async () => {
    app = await mount(
      <Window
        expose={(go) => {
          goTo = go;
        }}
      />,
    );
    const button = next(app.container);
    button.focus();
    await act(async () => {
      button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      button.click();
    });
    expect(announced(app.container)).toBe("Using the Interpreter");
    expect(document.activeElement).toBe(button);
  });

  it("moves focus to the reading's title when the move is made from the keyboard in the reader", async () => {
    app = await mount(
      <Window
        expose={(go) => {
          goTo = go;
        }}
      />,
    );
    const button = next(app.container);
    button.focus();
    await act(async () => {
      button.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      button.click();
    });
    expect(document.activeElement).toBe(title(app.container));
    expect(title(app.container).textContent).toBe("Using the Interpreter");
    // The focused title is what the screen reader reads, so the status does not say it a second time.
    expect(announced(app.container)).toBe("");
  });

  it("keeps focus in the page list while its arrow keys move through pages", async () => {
    app = await mount(
      <Window
        expose={(go) => {
          goTo = go;
        }}
      />,
    );
    const select = q<HTMLSelectElement>(app.container, ".book-nav-jump select");
    select.focus();
    await act(async () => {
      select.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      select.value = "2";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(document.activeElement).toBe(select);
    expect(announced(app.container)).toBe("An Informal Introduction");
  });

  it("never takes focus from the editor or the terminal", async () => {
    app = await mount(
      <Window
        expose={(go) => {
          goTo = go;
        }}
      />,
    );
    const outside = q<HTMLInputElement>(app.container, '[data-qa="outside"]');
    // A key pressed in the reader a moment ago, then the learner is typing elsewhere when the page moves.
    next(app.container).dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    outside.focus();
    await act(async () => goTo(2));
    expect(document.activeElement).toBe(outside);
    expect(announced(app.container)).toBe("An Informal Introduction");
    await act(async () => goTo(0));
    expect(announced(app.container)).toBe("Whetting Your Appetite");
  });

  it("moves focus to the title on Cmd/Ctrl+[ or ] from the native menu when focus was in the reader", async () => {
    app = await mount(
      <Window
        expose={(go) => {
          goTo = go;
        }}
      />,
    );
    const button = next(app.container);
    button.focus();
    // The menu took the key: no key event reaches the reader, only the action, which marks the change first.
    await act(async () => {
      markKeyboardPageChange();
      goTo(1);
    });
    expect(document.activeElement).toBe(title(app.container));
    expect(announced(app.container)).toBe("");
  });

  it("leaves focus in the editor on Cmd/Ctrl+[ or ], and only announces", async () => {
    app = await mount(
      <Window
        expose={(go) => {
          goTo = go;
        }}
      />,
    );
    const outside = q<HTMLInputElement>(app.container, '[data-qa="outside"]');
    outside.focus();
    await act(async () => {
      markKeyboardPageChange();
      goTo(2);
    });
    expect(document.activeElement).toBe(outside);
    expect(announced(app.container)).toBe("An Informal Introduction");
  });

  it("forgets the mark once used, so a later page change by the mouse only announces", async () => {
    app = await mount(
      <Window
        expose={(go) => {
          goTo = go;
        }}
      />,
    );
    const button = next(app.container);
    button.focus();
    await act(async () => {
      markKeyboardPageChange();
      goTo(1);
    });
    const heading = title(app.container);
    expect(document.activeElement).toBe(heading);
    await act(async () => goTo(2));
    expect(document.activeElement).toBe(heading);
    expect(announced(app.container)).toBe("An Informal Introduction");
  });

  it("is marked by the App's Previous and Next Page handler outside the editor", () => {
    const step = appSrc.slice(appSrc.indexOf("const stepSection"), appSrc.indexOf("const focusAfterRender"));
    expect(step).toMatch(/if \(editorHasFocus\(\)\)[\s\S]*markKeyboardPageChange\(\);[\s\S]*setActiveChapterIndex/);
  });
});
