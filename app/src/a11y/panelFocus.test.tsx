// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, useEffect, useState } from "react";
import { mount } from "./axeRender";
import { PANEL_FOCUS, focusFirst, focusPanelAfterRender, openReaderTab } from "./panelFocus";
import { CommandPalette } from "../components/CommandPalette";
import type { Command } from "./commandPalette";
import appSrc from "../App.tsx?raw";
import { ReaderPanel } from "../features/reader/ReaderPanel";
import { menuActions } from "../menu/menuTable";
import type { Chapter, ReaderTab } from "../types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => Promise.reject(new Error("no backend"))) }));

const chapters: Chapter[] = [{ id: "c1", title: "Whetting Your Appetite", content: "<p>One.</p>" }];
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 120));
  });

/** The reader beside a stand-in editor, with the tab switch App's View handlers make. */
function Window({ expose }: { expose: (show: (t: ReaderTab) => void) => void }) {
  const [tab, setTab] = useState<ReaderTab>("reader");
  useEffect(() => expose(setTab), [expose]);
  return (
    <>
      <input aria-label="Editor stand-in" data-qa="editor" />
      <ReaderPanel
        chapters={chapters}
        activeChapterIndex={0}
        setActiveChapterIndex={() => {}}
        readerTab={tab}
        setReaderTab={setTab}
        lessonNotice={null}
        packNotice={null}
      />
    </>
  );
}

describe("the View shortcuts", () => {
  let app: Awaited<ReturnType<typeof mount>> | null = null;
  afterEach(async () => {
    await app?.unmount();
    app = null;
    document.body.innerHTML = "";
  });

  it("cover each panel shortcut the menu table carries", () => {
    // A check item is a switch, not a panel: the help column's fold moves no focus of its own (helpFold.test.tsx).
    const withShortcut = menuActions()
      .filter((a) => a.path === "View" && a.accelerator && !a.native && !a.check)
      .map((a) => a.id);
    expect(withShortcut).toEqual(["view.reader", "view.guided"]);
    expect(
      menuActions()
        .filter((a) => a.path === "View" && a.accelerator && a.check)
        .map((a) => a.id),
    ).toEqual(["view.helpColumn"]);
    for (const id of withShortcut) expect(PANEL_FOCUS[id]?.length).toBeGreaterThan(0);
  });

  it("move focus from the editor to the tab they open: Browser, then Book", async () => {
    let show: (t: ReaderTab) => void = () => {};
    app = await mount(
      <Window
        expose={(s) => {
          show = s;
        }}
      />,
    );
    const editor = app.container.querySelector<HTMLInputElement>('[data-qa="editor"]')!;
    editor.focus();

    // The Browser, as the palette opens it.
    await act(async () => show("browser"));
    focusPanelAfterRender("view.browser");
    await settle();
    expect(document.activeElement?.id).toBe("tab-browser");
    expect(document.activeElement?.getAttribute("aria-selected")).toBe("true");

    // Cmd/Ctrl+1: the Book.
    editor.focus();
    await act(async () => show("reader"));
    focusPanelAfterRender("view.reader");
    await settle();
    expect(document.activeElement?.id).toBe("tab-ereader");
  });

  it("move focus to the lesson, or to the help column's first heading on a page without one", async () => {
    document.body.innerHTML = `
      <div class="help-column"><section><h3>Stuck?</h3></section></div>
      <input id="editor" />`;
    (document.getElementById("editor") as HTMLInputElement).focus();
    focusPanelAfterRender("view.guided");
    await settle();
    expect(document.activeElement?.textContent).toBe("Stuck?");
    expect(document.activeElement?.getAttribute("tabindex")).toBe("-1");

    document.body.innerHTML = `
      <div class="help-column"><button type="button" data-qa="lesson-toggle">1.1 Hello</button><h3>Stuck?</h3></div>`;
    expect(focusFirst(PANEL_FOCUS["view.guided"])).toBe(true);
    expect(document.activeElement?.getAttribute("data-qa")).toBe("lesson-toggle");
  });

  it("skip a place that is hidden", () => {
    document.body.innerHTML = `<div hidden><button id="a">A</button></div><button id="b">B</button>`;
    expect(focusFirst(["#a", "#b"])).toBe(true);
    expect(document.activeElement?.id).toBe("b");
    expect(focusFirst(["#missing"])).toBe(false);
  });
});

/** The reader, a stand-in editor and the command palette, open from the start as Ctrl/Cmd+K leaves it. */
function PaletteWindow({ run }: { run: (show: (t: ReaderTab) => void) => void }) {
  const [tab, setTab] = useState<ReaderTab>("reader");
  const [open, setOpen] = useState(false);
  const commands: Command[] = [
    { id: "panel-browser", title: "Open the Browser", kind: "panel", run: () => run(setTab) },
  ];
  return (
    <>
      <input aria-label="Editor stand-in" data-qa="editor" />
      <button type="button" data-qa="open-palette" onClick={() => setOpen(true)}>
        Palette
      </button>
      <ReaderPanel
        chapters={chapters}
        activeChapterIndex={0}
        setActiveChapterIndex={() => {}}
        readerTab={tab}
        setReaderTab={setTab}
        lessonNotice={null}
        packNotice={null}
      />
      {open && <CommandPalette commands={commands} onClose={() => setOpen(false)} />}
    </>
  );
}

describe("the command palette's panel entries", () => {
  let app: Awaited<ReturnType<typeof mount>> | null = null;
  const realScroll = Element.prototype.scrollIntoView;
  afterEach(async () => {
    await app?.unmount();
    app = null;
    document.body.innerHTML = "";
    Element.prototype.scrollIntoView = realScroll;
  });

  it("move focus to the panel they open, after the palette hands focus back", async () => {
    Element.prototype.scrollIntoView = () => {};
    app = await mount(<PaletteWindow run={(show) => openReaderTab("browser", show)} />);
    const editor = app.container.querySelector<HTMLInputElement>('[data-qa="editor"]')!;
    editor.focus();
    await act(async () => app!.container.querySelector<HTMLButtonElement>('[data-qa="open-palette"]')!.click());
    const input = document.activeElement as HTMLElement;
    expect(input.tagName).toBe("INPUT");
    expect(input).not.toBe(editor);
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
    await settle();
    expect(document.activeElement?.id).toBe("tab-browser");
  });

  it("left focus where the palette was opened from when they only switched the tab (the fault this fixes)", async () => {
    Element.prototype.scrollIntoView = () => {};
    app = await mount(<PaletteWindow run={(show) => show("browser")} />);
    const opener = app.container.querySelector<HTMLButtonElement>('[data-qa="open-palette"]')!;
    opener.focus();
    await act(async () => opener.click());
    await act(async () =>
      (document.activeElement as HTMLElement).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      ),
    );
    await settle();
    expect(document.activeElement).toBe(opener);
    expect(app.container.querySelector("#tab-browser")?.getAttribute("aria-selected")).toBe("true");
  });

  it("are the App's palette entries for the Book and the Browser tab", () => {
    for (const tab of ["reader", "browser"]) {
      expect(appSrc).toContain(`run: () => openReaderTab("${tab}", showReaderTab)`);
    }
    expect(PANEL_FOCUS["view.browser"]).toEqual(["#tab-browser"]);
  });
});

describe("the Practice Record", () => {
  it("opens from File > Practice Record… and the palette as a dialog, not a reader tab", () => {
    const record = menuActions().find((a) => a.id === "file.record");
    expect(record?.path).toBe("File");
    expect(menuActions().some((a) => a.id === "view.record")).toBe(false);
    expect(appSrc).toContain(`"file.record": () => setRecordOpen(true)`);
    expect(appSrc).toMatch(/title: "Open the Practice Record"[^}]*run: \(\) => setRecordOpen\(true\)/);
    expect(appSrc).not.toContain(`openReaderTab("record"`);
  });
});
