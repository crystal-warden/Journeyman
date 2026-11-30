// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { mount, violations } from "../../a11y/axeRender";
import { focusPanelAfterRender } from "../../a11y/panelFocus";
import { SkipLinks } from "../../a11y/SkipLinks";
import { MENU_TABLE, dispatchMenuAction, menuActions, type MenuHandlers } from "../../menu/menuTable";
import { formatAccelerator } from "../../menu/shortcuts";
import { failureView, useLastRun } from "../now/lastRun";
import { HelpColumn } from "./HelpColumn";
import { FOLD_KEY, autoFolded, useHelpFold } from "./helpFold";
import appSrcRaw from "../../App.tsx?raw";

// Read with its whitespace folded, so a formatter's line breaks do not change what the test sees.
const appSrc = appSrcRaw.replace(/\s+/g, " ");

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 120));
  });

/**
 * The right column as App wires it: the fold from what the column holds (a failure is the last run on this page), the
 * View menu's handler for the fold, and "show the lesson", which unfolds the column and then moves focus into it.
 */
function Window({ mentor, lesson, expose }: { mentor: boolean; lesson: boolean; expose: (h: MenuHandlers) => void }) {
  const last = useLastRun((s) => s.last);
  const fold = useHelpFold({ mentor, lesson, failure: failureView(last, "c1", false).failure !== null });
  expose({
    "view.helpColumn": fold.toggle,
    "view.guided": () => {
      fold.reveal();
      focusPanelAfterRender("view.guided");
    },
  });
  return (
    <>
      <SkipLinks onReveal={fold.reveal} />
      <input aria-label="Editor stand-in" data-qa="editor" />
      <HelpColumn
        tab="lesson"
        onTab={() => {}}
        folded={fold.folded}
        onToggleFold={fold.toggle}
        badge={fold.badge}
        shortcut="Ctrl+Shift+H"
        stuck={
          <section aria-label="Help when you are stuck">
            <h3>Stuck?</h3>
          </section>
        }
        lesson={
          lesson ? (
            <button type="button" data-qa="lesson-toggle">
              1.1 Hello
            </button>
          ) : null
        }
        mentor={mentor ? <p>Ask the mentor.</p> : null}
      />
    </>
  );
}

const failed = () =>
  act(async () => {
    useLastRun.getState().record({
      chapterId: "c1",
      command: "python -m unittest",
      success: false,
      advanced: [],
      failure: { failedTests: ["test_rate"], errorLine: "AssertionError: 3 != 4", excerpt: ["AssertionError: 3 != 4"] },
    });
  });
const passed = () =>
  act(async () => {
    useLastRun
      .getState()
      .record({ chapterId: "c1", command: "python -m unittest", success: true, advanced: [], failure: null });
  });

describe("the help column's fold", () => {
  let app: Awaited<ReturnType<typeof mount>> | null = null;
  let handlers: MenuHandlers = {};
  const open = (props: { mentor: boolean; lesson: boolean }) =>
    mount(
      <Window
        {...props}
        expose={(h) => {
          handlers = h;
        }}
      />,
    );
  const column = () => app!.container.querySelector<HTMLElement>('[data-qa="help-column"]')!;
  const toggle = () => app!.container.querySelector<HTMLButtonElement>('[data-qa="help-fold-toggle"]')!;
  const isFolded = () => column().classList.contains("folded");
  const announced = () => app!.container.querySelector('[data-qa="help-fold-announcer"]')!.textContent;
  const click = (el: HTMLElement) =>
    act(async () => {
      el.click();
    });

  beforeEach(() => {
    localStorage.clear();
    useLastRun.setState({ last: null });
  });
  afterEach(async () => {
    await app?.unmount();
    app = null;
    document.body.innerHTML = "";
  });

  it("folds and unfolds by its button, says so, and remembers the choice on this computer", async () => {
    app = await open({ mentor: true, lesson: true });
    expect(isFolded()).toBe(false);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(announced()).toBe("");

    await click(toggle());
    expect(isFolded()).toBe(true);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect((app.container.querySelector("#help-column-body") as HTMLElement).hidden).toBe(true);
    expect(announced()).toBe("Help column folded. A lesson is on show.");
    expect(localStorage.getItem(FOLD_KEY)).toBe("1");

    // The next launch starts from the remembered choice.
    await app.unmount();
    app = await open({ mentor: true, lesson: true });
    expect(isFolded()).toBe(true);
    await click(toggle());
    expect(isFolded()).toBe(false);
    expect(announced()).toBe("Help column open.");
    expect(localStorage.getItem(FOLD_KEY)).toBe("0");
  });

  it("folds and unfolds by the View menu's item and its shortcut, which no other item carries", async () => {
    const item = menuActions(MENU_TABLE).find((a) => a.id === "view.helpColumn")!;
    expect(item.path).toBe("View");
    expect(item.check).toBe(true);
    expect(formatAccelerator(item.accelerator!, "mac")).toBe("⇧⌘H");
    expect(formatAccelerator(item.accelerator!, "other")).toBe("Ctrl+Shift+H");
    expect(menuActions(MENU_TABLE).filter((a) => a.accelerator === item.accelerator)).toHaveLength(1);

    app = await open({ mentor: true, lesson: false });
    await act(async () => {
      dispatchMenuAction("view.helpColumn", handlers);
    });
    expect(isFolded()).toBe(true);
    await act(async () => {
      dispatchMenuAction("view.helpColumn", handlers);
    });
    expect(isFolded()).toBe(false);
    expect(localStorage.getItem(FOLD_KEY)).toBe("0");
  });

  it("starts folded with no mentor and nothing but the idle Stuck? note, with no badge on the rail", async () => {
    // Even after a launch where the learner left it open: the idle column folds at the start.
    localStorage.setItem(FOLD_KEY, "0");
    app = await open({ mentor: false, lesson: false });
    expect(isFolded()).toBe(true);
    expect(app.container.querySelector('[data-qa="help-fold-badge"]')).toBeNull();
    expect(toggle().getAttribute("aria-describedby")).toBeNull();
    expect(announced()).toBe("");
  });

  it("opens itself when a run fails, and folds again once the failure is gone", async () => {
    app = await open({ mentor: false, lesson: false });
    expect(isFolded()).toBe(true);
    await failed();
    expect(isFolded()).toBe(false);
    expect(announced()).toBe("Help column open.");
    await passed();
    expect(isFolded()).toBe(true);
  });

  it("never folds on its own with a mentor or with a lesson on show", async () => {
    for (const props of [
      { mentor: true, lesson: false },
      { mentor: false, lesson: true },
      { mentor: true, lesson: true },
    ]) {
      app = await open(props);
      expect(isFolded(), JSON.stringify(props)).toBe(false);
      await failed();
      await passed();
      expect(isFolded(), JSON.stringify(props)).toBe(false);
      await app.unmount();
      app = null;
      useLastRun.setState({ last: null });
    }
    expect(autoFolded({ mentor: true, lesson: false, failure: false }, null)).toBe(false);
    expect(autoFolded({ mentor: false, lesson: true, failure: false }, null)).toBe(false);
    expect(autoFolded({ mentor: false, lesson: false, failure: false }, false)).toBe(true);
    expect(autoFolded({ mentor: false, lesson: false, failure: true }, true)).toBe(false);
  });

  it("keeps the learner's own choice over the automatic one until the next launch", async () => {
    app = await open({ mentor: false, lesson: false });
    expect(isFolded()).toBe(true);
    // Unfolded by hand, an idle column stays open.
    await click(toggle());
    await failed();
    await passed();
    expect(isFolded()).toBe(false);
    // Folded by hand, a failed run does not open it, and the rail's badge says what waits there.
    await click(toggle());
    await failed();
    expect(isFolded()).toBe(true);
    expect(app.container.querySelector('[data-qa="help-fold-badge"]')?.textContent).toBe(
      "Help for your failed run is waiting",
    );
    expect(toggle().getAttribute("aria-describedby")).toBe("help-fold-badge");

    // The next launch: the automatic fold decides again, and the failure opens the column.
    await app.unmount();
    app = await open({ mentor: false, lesson: false });
    expect(isFolded()).toBe(false);
  });

  it("unfolds when the lesson is shown, and moves focus into it", async () => {
    localStorage.setItem(FOLD_KEY, "1");
    app = await open({ mentor: true, lesson: true });
    expect(isFolded()).toBe(true);
    expect(app.container.querySelector('[data-qa="help-fold-badge"]')?.textContent).toBe("A lesson is on show");
    app.container.querySelector<HTMLInputElement>('[data-qa="editor"]')!.focus();
    await act(async () => {
      handlers["view.guided"]!();
    });
    await settle();
    expect(isFolded()).toBe(false);
    expect(document.activeElement?.getAttribute("data-qa")).toBe("lesson-toggle");
  });

  it("unfolds for the skip link to the lesson", async () => {
    localStorage.setItem(FOLD_KEY, "1");
    app = await open({ mentor: false, lesson: true });
    expect(isFolded()).toBe(true);
    const link = [...app.container.querySelectorAll<HTMLAnchorElement>(".skip-link")].find(
      (a) => a.textContent === "Skip to the lesson",
    )!;
    await click(link);
    await settle();
    expect(isFolded()).toBe(false);
    // The selector list matches the column before the lesson panel inside it, in document order.
    expect(document.activeElement?.getAttribute("data-qa")).toBe("help-column");
  });

  it("moves focus to its button when it folds with focus inside it, and leaves focus elsewhere alone", async () => {
    app = await open({ mentor: true, lesson: true });
    app.container.querySelector<HTMLButtonElement>('[data-qa="lesson-toggle"]')!.focus();
    await act(async () => {
      dispatchMenuAction("view.helpColumn", handlers);
    });
    expect(document.activeElement).toBe(toggle());
    // Unfolding keeps focus on the same button.
    await click(toggle());
    expect(document.activeElement).toBe(toggle());

    const editor = app.container.querySelector<HTMLInputElement>('[data-qa="editor"]')!;
    editor.focus();
    await act(async () => {
      dispatchMenuAction("view.helpColumn", handlers);
    });
    expect(isFolded()).toBe(true);
    expect(document.activeElement).toBe(editor);
  });

  it("passes axe folded and open, with and without its badge", async () => {
    app = await open({ mentor: true, lesson: true });
    expect(await violations(app.container)).toEqual([]);
    await click(toggle());
    expect(isFolded()).toBe(true);
    expect(await violations(app.container)).toEqual([]);
    await app.unmount();
    app = await open({ mentor: false, lesson: false });
    expect(isFolded()).toBe(true);
    expect(await violations(app.container)).toEqual([]);
  });

  it("is wired in App: the column, the View item's check, the skip links, and every move to the lesson or the mentor", () => {
    expect(appSrc).toContain('"view.helpColumn": () =>');
    expect(appSrc).toContain('"view.helpColumn": !helpFolded');
    expect(appSrc).toContain("<SkipLinks onReveal={helpFold.reveal} />");
    expect(appSrc).toMatch(/const showHelpTab = [^\n]*helpFold\.reveal\(\)/);
    expect(appSrc).toMatch(/const focusLesson = \(\) => \{ showHelpTab\("lesson"\)/);
    expect(appSrc).toContain("folded={helpFolded}");
  });
});

describe("the mentor's status on this device, in the help column", () => {
  let app: Awaited<ReturnType<typeof mount>> | null = null;
  afterEach(async () => {
    await app?.unmount();
    app = null;
    document.body.innerHTML = "";
  });
  const column = (folded: boolean, onDevice = () => {}) => (
    <HelpColumn
      tab="lesson"
      onTab={() => {}}
      folded={folded}
      onToggleFold={() => {}}
      badge={folded ? "A lesson is on show" : null}
      device="No mentor on this device"
      onDevice={onDevice}
      stuck={<p>Stuck?</p>}
      lesson={<p>1.1 Hello</p>}
      mentor={null}
    />
  );
  const status = () => app!.container.querySelector<HTMLElement>('[data-qa="help-device"]');
  const toggle = () => app!.container.querySelector<HTMLButtonElement>('[data-qa="help-fold-toggle"]')!;

  it("open, is a button in the column's header that opens what this computer runs", async () => {
    let opened = 0;
    app = await mount(
      column(false, () => {
        opened++;
      }),
    );
    expect(status()!.tagName).toBe("BUTTON");
    expect(status()!.textContent).toBe("No mentor on this device");
    expect(status()!.closest(".help-column-head")).not.toBeNull();
    await act(async () => {
      status()!.click();
    });
    expect(opened).toBe(1);
    expect(await violations(app.container)).toEqual([]);
  });

  it("folded, is part of the rail button's description, so a screen reader still hears it", async () => {
    app = await mount(column(true));
    const ids = toggle().getAttribute("aria-describedby")!.split(" ");
    expect(ids).toEqual(["help-fold-badge", "help-fold-device"]);
    expect(ids.map((id) => app!.container.querySelector(`#${id}`)!.textContent)).toEqual([
      "A lesson is on show",
      "No mentor on this device",
    ]);
    expect(await violations(app.container)).toEqual([]);
  });

  it("is wired in App from the mentor's state, and the top bar no longer carries it", () => {
    expect(appSrc).toMatch(/<HelpColumn[\s\S]*device=\{ mentorAvailable \?[\s\S]*?"No mentor on this device" \}/);
    expect(appSrc).toContain("onDevice={() => setSettings({})}");
    expect(appSrc).not.toMatch(/<Toolbar[^>]*device=/);
  });
});
