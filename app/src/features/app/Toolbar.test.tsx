// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { renderToString } from "react-dom/server";
import { mount, violations } from "../../a11y/axeRender";
import { TopBar } from "../../components/TopBar";
import { ReaderPanel } from "../reader/ReaderPanel";
import { Toolbar, type ToolbarProps } from "./Toolbar";
import { helpActions, optionsActions } from "./helpActions";
import { MENU_TABLE, menuActions, toolbarActions } from "../../menu/menuTable";
import { menuPaletteCommands } from "../../menu/shortcuts";
import appSrc from "../../App.tsx?raw";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const noop = () => {};
const handlers = Object.fromEntries(
  ["run.run", "run.check", "run.test", "run.debug", "run.stop", "file.record", "app.settings", "file.library"].map(
    (id) => [id, noop],
  ),
);
const props: ToolbarProps = {
  handlers,
  enabled: { "run.stop": false },
  checked: { "view.theme.dark": true },
  storeBuild: false,
  where: { pack: "Python: The Quality Desk", section: "3.2 Lists", step: 2, steps: 5 },
  onWhere: noop,
  platform: "other",
};

describe("the toolbar", () => {
  const html = renderToString(<Toolbar {...props} />);

  it("is a labelled toolbar of labelled groups", () => {
    expect(html).toMatch(/role="toolbar"[^>]*aria-label="Journeyman toolbar"/);
    for (const g of ["Run", "Where you are"]) expect(html).toContain(`aria-label="${g}"`);
  });

  it("shows the Run group from the menu table, in menu order, disabled items marked rather than removed", () => {
    const labels = [...html.matchAll(/data-qa="(run|check|test|debug|stop)"/g)].map((m) => m[1]);
    expect(labels).toEqual(["run", "check", "test", "debug", "stop"]);
    expect(html).toMatch(/aria-disabled="true"[^>]*>Stop</);
  });

  it("leaves out a run action the window has no handler for (no debugger in the pack)", () => {
    const { ["run.debug"]: _debug, ...rest } = handlers;
    void _debug;
    expect(renderToString(<Toolbar {...props} handlers={rest} />)).not.toContain('data-qa="debug"');
  });

  it("says where the learner is", () => {
    expect(html).toContain("Python: The Quality Desk › 3.2 Lists · Step 2 of 5");
  });

  it("no longer shows the Practice Record, the device's mentor status, the Library, or separate Options and Help", () => {
    expect(html).not.toContain("Practice Record");
    expect(html).not.toMatch(/mentor (on|in) this/i);
    expect(html).not.toContain("Mentor:");
    expect(html).not.toContain("Library");
    for (const qa of ["toolbar-record", "toolbar-device", "toolbar-options", "toolbar-help"])
      expect(html).not.toContain(`data-qa="${qa}"`);
  });

  it("offers one More menu button, named More, its glyph hidden from screen readers, closed until opened", () => {
    const more = html.match(/<button[^>]*data-qa="toolbar-more"[^>]*>.*?<\/button>/)![0];
    expect(more).toMatch(/aria-label="More"/);
    expect(more).toMatch(/aria-haspopup="menu"/);
    expect(more).toMatch(/aria-expanded="false"/);
    expect(more).toMatch(/<span[^>]*aria-hidden="true"[^>]*>⋯<\/span>/);
    expect(html.match(/aria-haspopup="menu"/g)).toHaveLength(1);
    expect(html).not.toContain('role="menu"');
  });

  it("draws every item from the menu table: Options holds the display settings and the Library, Help the help items", () => {
    expect(toolbarActions("options").map((a) => a.id)).toEqual(
      expect.arrayContaining([
        "file.library",
        "view.theme.dark",
        "view.text.larger",
        "app.settings",
        "file.commit",
        "edit.find",
      ]),
    );
    expect(toolbarActions("help").map((a) => a.id)).toEqual(
      expect.arrayContaining(["help.reportProblem", "help.shortcuts"]),
    );
    expect(optionsActions({}, false)[0].id).toBe("file.library");
  });

  it("offers Check AI-Generated Text, and hides it in a pack with no mentor", () => {
    expect(helpActions({}, false).map((a) => a.id)).toContain("help.checkAiText");
    expect(helpActions({ "help.checkAiText": false }, false).map((a) => a.id)).not.toContain("help.checkAiText");
    expect(helpActions({ "help.askMentor": false }, false).map((a) => a.id)).not.toContain("help.askMentor");
  });
});

describe("the More menu, opened", () => {
  let app: Awaited<ReturnType<typeof mount>> | null = null;
  afterEach(async () => {
    await app?.unmount();
    app = null;
    document.body.innerHTML = "";
  });

  const more = () => app!.container.querySelector<HTMLButtonElement>('[data-qa="toolbar-more"]')!;
  const menu = () => app!.container.querySelector<HTMLElement>('[role="menu"]');
  const key = (el: Element, k: string) =>
    act(async () => {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
    });
  const openWith = async (p: ToolbarProps = props) => {
    app = await mount(<Toolbar {...p} />);
    more().focus();
    await key(more(), "ArrowDown");
  };

  it("holds every former Options and Help item, in two labelled sections, Open Library first", async () => {
    await openWith();
    expect(more().getAttribute("aria-expanded")).toBe("true");
    expect(menu()!.getAttribute("aria-label")).toBe("More");
    const sections = [...menu()!.querySelectorAll<HTMLElement>(":scope > [role=group]")];
    expect(sections.map((s) => s.getAttribute("aria-label"))).toEqual(["Options", "Help"]);
    const ids = (s: HTMLElement) =>
      [...s.querySelectorAll("[data-action]")].map((el) => el.getAttribute("data-action"));
    expect(ids(sections[0])).toEqual(optionsActions(props.enabled, false).map((a) => a.id));
    expect(ids(sections[1])).toEqual(helpActions(props.enabled, false).map((a) => a.id));
    expect(ids(sections[0])[0]).toBe("file.library");
    // Everything the two old menus held is here.
    for (const a of [...toolbarActions("options"), ...toolbarActions("help")])
      expect(menu()!.querySelector(`[data-action="${a.id}"]`), a.id).not.toBeNull();
  });

  it("keeps the items' checks, shortcuts and enabled states", async () => {
    await openWith({ ...props, enabled: { ...props.enabled, "file.commit": false } });
    const item = (id: string) => menu()!.querySelector<HTMLElement>(`[data-action="${id}"]`)!;
    expect(item("view.theme.dark").getAttribute("role")).toBe("menuitemradio");
    expect(item("view.theme.dark").getAttribute("aria-checked")).toBe("true");
    expect(item("view.theme.light").getAttribute("aria-checked")).toBe("false");
    expect(item("view.helpColumn").getAttribute("role")).toBe("menuitemcheckbox");
    expect(item("file.commit").getAttribute("aria-disabled")).toBe("true");
    expect(item("file.library").textContent).toContain("Ctrl+L");
    expect(item("file.library").getAttribute("aria-keyshortcuts")).toBe("Control+L");
    expect(item("view.text.larger").getAttribute("aria-keyshortcuts")).toBe("Control+=");
    // The Theme submenu's items sit together under its name.
    expect(item("view.theme.dark").closest("[role=group]")!.getAttribute("aria-label")).toBe("Theme");
  });

  it("moves with the arrow keys and closes on Escape, returning focus to More", async () => {
    await openWith();
    const items = [...menu()!.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
    expect(document.activeElement).toBe(items[0]);
    await key(document.activeElement!, "ArrowDown");
    expect(document.activeElement).toBe(items[1]);
    await key(document.activeElement!, "End");
    expect(document.activeElement).toBe(items[items.length - 1]);
    await key(document.activeElement!, "Escape");
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(more());
  });

  it("passes axe, closed and open, in the top bar", async () => {
    app = await mount(<TopBar aiActive toolbar={<Toolbar {...props} />} />);
    expect(await violations(app.container)).toEqual([]);
    more().focus();
    await key(more(), "ArrowDown");
    expect(menu()).not.toBeNull();
    expect(await violations(app.container)).toEqual([]);
  });
});

describe("the Library, without its top-bar button", () => {
  it("is offered on the no-pack page, and still opens from the menu, its shortcut and the palette", async () => {
    let opened = 0;
    const { container, unmount } = await mount(
      <ReaderPanel
        chapters={[]}
        activeChapterIndex={0}
        setActiveChapterIndex={noop}
        readerTab="reader"
        setReaderTab={noop}
        lessonNotice={null}
        packNotice="No content pack is installed."
        contentMap={{
          onOpenLibrary: () => {
            opened++;
          },
        }}
      />,
    );
    const button = container.querySelector<HTMLButtonElement>('[data-qa="open-library"]')!;
    expect(button.textContent).toBe("Open the Library");
    await act(async () => {
      button.click();
    });
    expect(opened).toBe(1);
    await unmount();

    const item = menuActions(MENU_TABLE).find((a) => a.id === "file.library")!;
    expect(item.path).toBe("File");
    expect(item.accelerator).toBe("CmdOrCtrl+L");
    expect(menuPaletteCommands({ "file.library": noop }, "other").map((c) => c.id)).toContain("menu-file.library");
    expect(appSrc).toContain('"file.library": () => openLibrary(false)');
    expect(appSrc).toContain('onOpenLibrary: packState.status === "none" ? () => openLibrary(false) : undefined');
    expect(appSrc).toContain("onUnlock: storeBuild || !paidPacks ? undefined : () => openLibrary(true)");
  });
});

describe("the top bar", () => {
  it("shows the AI disclosure as a chip reading AI, named and titled by its full wording", async () => {
    const { container, unmount } = await mount(<TopBar aiActive toolbar={<Toolbar {...props} />} />);
    const chip = container.querySelector<HTMLElement>('[data-qa="ai-disclosure"]')!;
    expect(chip.textContent).toBe("AI");
    expect(chip.getAttribute("role")).toBe("img");
    expect(chip.getAttribute("aria-label")).toBe("AI-Disclosure Active");
    expect(chip.getAttribute("title")).toBe("AI-Disclosure Active");
    expect(container.querySelector('[data-qa="library"]')).toBeNull();
    expect(container.textContent).not.toContain("Practice Record");
    expect(container.textContent).not.toContain("No mentor on this device");
    await unmount();
  });
});
