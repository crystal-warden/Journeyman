// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { mount, violations } from "./axeRender";
import { ReaderPanel } from "../features/reader/ReaderPanel";
import { CodeMapPanel } from "../features/codemap/CodeMapPanel";
import { HelpColumn, type HelpTab } from "../features/app/HelpColumn";
import { WorkspaceSurface } from "../features/app/WorkspaceModeTabs";
import type { WorkspaceMode } from "../features/app/workspaceMode";
import { IdePanel } from "../features/editor/IdePanel";
import type { Chapter, ReaderTab } from "../types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

/**
 * What every tab list in the window must hold to: it contains tabs and nothing else a screen reader would meet; each
 * tab has an id and names, through aria-controls, a tabpanel that is in the window; the selected tab's panel is
 * labelled by that tab, and a panel the tabs share is labelled by the selected one.
 */
function tabListProblems(root: HTMLElement): string[] {
  const out: string[] = [];
  const lists = [...root.querySelectorAll<HTMLElement>('[role="tablist"]')];
  if (lists.length === 0) out.push("no tab list");
  for (const list of lists) {
    const name = list.getAttribute("aria-label") ?? "(unnamed)";
    const tabs = [...list.querySelectorAll<HTMLElement>('[role="tab"]')];
    if (tabs.length === 0) out.push(`${name}: no tabs`);
    // Anything else inside the list, outside a tab, that assistive technology would see.
    for (const el of list.querySelectorAll<HTMLElement>("*")) {
      if (el.closest('[role="tab"]') || el.closest('[aria-hidden="true"]')) continue;
      const role = el.getAttribute("role");
      if (role === "presentation" || role === "none") continue;
      if (
        role ||
        /^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(el.tagName) ||
        (el.children.length === 0 && el.textContent?.trim())
      ) {
        out.push(
          `${name}: holds ${el.tagName.toLowerCase()}${role ? `[role=${role}]` : ""} "${el.textContent?.trim()}"`,
        );
      }
    }
    const selected = tabs.filter((t) => t.getAttribute("aria-selected") === "true");
    if (selected.length !== 1) out.push(`${name}: ${selected.length} tabs selected`);
    for (const tab of tabs) {
      if (!tab.id) out.push(`${name}: a tab has no id`);
      const panelId = tab.getAttribute("aria-controls");
      const panel = panelId ? document.getElementById(panelId) : null;
      if (!panel) {
        out.push(`${name}: ${tab.id} controls "${panelId}", which is not in the window`);
        continue;
      }
      if (panel.getAttribute("role") !== "tabpanel") out.push(`${name}: #${panelId} is not a tabpanel`);
      const by = panel.getAttribute("aria-labelledby");
      if (tab.getAttribute("aria-selected") === "true" && by !== tab.id)
        out.push(`${name}: #${panelId} is labelled by ${by}, not ${tab.id}`);
      if (!by || !tabs.some((t) => t.id === by))
        out.push(`${name}: #${panelId} is labelled by ${by}, which is no tab here`);
      if (tab.getAttribute("aria-selected") === "true" && panel.hidden)
        out.push(`${name}: the selected tab's panel is hidden`);
    }
    // One Tab stop: only the selected tab is in the tab order.
    if (tabs.filter((t) => t.tabIndex === 0).length !== 1) out.push(`${name}: not exactly one tab in the tab order`);
  }
  return out;
}

const selectedTab = (root: HTMLElement, list: string) =>
  root.querySelector<HTMLElement>(`[role="tablist"][aria-label="${list}"] [role="tab"][aria-selected="true"]`)!;

/** Press a key on the selected tab of a list, as the learner does, and say which tab is selected and focused then. */
async function press(root: HTMLElement, list: string, key: string) {
  const tab = selectedTab(root, list);
  tab.focus();
  await act(async () => {
    tab.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
  const now = selectedTab(root, list);
  expect(document.activeElement).toBe(now);
  return now.textContent?.trim();
}

async function expectSound(root: HTMLElement) {
  expect(tabListProblems(root)).toEqual([]);
  expect(await violations(root)).toEqual([]);
}

const chapters: Chapter[] = [{ id: "c1", title: "Whetting Your Appetite", content: "<p>One.</p>" }];

function Reader() {
  const [tab, setTab] = useState<ReaderTab>("reader");
  return (
    <ReaderPanel
      chapters={chapters}
      activeChapterIndex={0}
      setActiveChapterIndex={() => {}}
      readerTab={tab}
      setReaderTab={setTab}
      lessonNotice={null}
      packNotice={null}
      codeMap={(visible) => (
        <CodeMapPanel toolchain={{ commands: [{ name: "codemap" }] } as never} visible={visible} onOpen={() => {}} />
      )}
    />
  );
}

function Help() {
  const [tab, setTab] = useState<HelpTab>("lesson");
  return (
    <HelpColumn
      tab={tab}
      onTab={setTab}
      stuck={<p>Stuck?</p>}
      lesson={<h2>1.1 Hello</h2>}
      mentor={<p>Ask the mentor.</p>}
    />
  );
}

function Workspace() {
  const [mode, setMode] = useState<WorkspaceMode>("editor");
  return (
    <WorkspaceSurface
      usesFlowLab
      mode={mode}
      setMode={setMode}
      style={{}}
      editor={<p>The editor.</p>}
      flowLab={<p>Flow Lab.</p>}
    />
  );
}

function Editor() {
  const files = ["main.py", "qdesk/rules.py", "notes.md"];
  const [active, setActive] = useState(files[0]);
  return (
    <IdePanel
      activeFile={active}
      openFiles={files}
      onSelectFile={setActive}
      onCloseFile={() => {}}
      onCommitToRecord={async () => ({ manifestHash: "", compile: "" })}
      saveState="saved"
      theme="dark"
    />
  );
}

describe("tabs and their panels", () => {
  let app: Awaited<ReturnType<typeof mount>> | null = null;
  afterEach(async () => {
    await app?.unmount();
    app = null;
  });

  it("the check itself flags a status inside a tab list and a tab whose panel is missing", async () => {
    app = await mount(
      <div role="tablist" aria-label="Broken">
        <div>
          <button type="button" role="tab" id="t1" aria-selected="true" aria-controls="p1" tabIndex={0}>
            One
          </button>
          <span role="status">✓ Saved</span>
        </div>
        <button type="button" role="tab" id="t2" aria-selected="false" aria-controls="p2" tabIndex={-1}>
          Two
        </button>
        <div id="p1" role="tabpanel" aria-labelledby="t1" />
      </div>,
    );
    expect(tabListProblems(app.container)).toEqual([
      'Broken: holds span[role=status] "✓ Saved"',
      'Broken: holds div[role=tabpanel] ""',
      'Broken: t2 controls "p2", which is not in the window',
    ]);
  });

  it("Book, Browser and Code map: every tab's panel is in the window, whichever is chosen", async () => {
    app = await mount(<Reader />);
    await expectSound(app.container);
    expect(await press(app.container, "Learning Materials", "ArrowRight")).toBe("🌐 Browser");
    await expectSound(app.container);
    expect(await press(app.container, "Learning Materials", "End")).toBe("🗺 Code map");
    await expectSound(app.container);
    expect(await press(app.container, "Learning Materials", "Home")).toBe("📖 Book");
  });

  it("Lesson and Mentor: the mentor's panel is there while the lesson shows, and the other way round", async () => {
    app = await mount(<Help />);
    await expectSound(app.container);
    expect(await press(app.container, "Lesson and mentor", "ArrowRight")).toBe("💬 Mentor");
    expect(app.container.querySelector("#help-mentor-panel")?.textContent).toBe("Ask the mentor.");
    expect((app.container.querySelector("#help-lesson-panel") as HTMLElement).hidden).toBe(true);
    await expectSound(app.container);
    expect(await press(app.container, "Lesson and mentor", "ArrowLeft")).toBe("🧭 Lesson");
  });

  it("Lesson and Mentor in a folded column: the tabs stay sound once it opens, and the rail passes axe", async () => {
    app = await mount(
      <HelpColumn
        tab="lesson"
        onTab={() => {}}
        stuck={null}
        lesson={<h2>1.1 Hello</h2>}
        mentor={<p>Ask the mentor.</p>}
        folded
        onToggleFold={() => {}}
        badge="A lesson is on show"
      />,
    );
    // Folded, the tabs and their panels are all inside the hidden body: nothing of them is in the tab order.
    expect(app.container.querySelector('[role="tablist"]')?.closest("[hidden]")).not.toBeNull();
    expect(await violations(app.container)).toEqual([]);
    await app.rerender(
      <HelpColumn
        tab="lesson"
        onTab={() => {}}
        stuck={null}
        lesson={<h2>1.1 Hello</h2>}
        mentor={<p>Ask the mentor.</p>}
        folded={false}
        onToggleFold={() => {}}
        badge="A lesson is on show"
      />,
    );
    await expectSound(app.container);
  });

  it("Lesson alone, or the mentor alone, has no tabs and no dangling tab panel", async () => {
    app = await mount(
      <HelpColumn tab="lesson" onTab={() => {}} stuck={null} lesson={<h2>1.1 Hello</h2>} mentor={null} />,
    );
    expect(app.container.querySelector('[role="tablist"], [role="tabpanel"]')).toBeNull();
    expect(await violations(app.container)).toEqual([]);
  });

  it("Editor and Flow Lab: linked to their panels, and the arrow keys switch them", async () => {
    app = await mount(<Workspace />);
    await expectSound(app.container);
    expect(await press(app.container, "Workspace surface", "ArrowRight")).toBe("Flow Lab");
    expect(app.container.querySelector("#workspace-flowlab-panel")?.textContent).toBe("Flow Lab.");
    await expectSound(app.container);
    expect(await press(app.container, "Workspace surface", "ArrowRight")).toBe("Editor");
  });

  it("the open files: tabs only in the list, all controlling the editor, which the chosen file's tab labels", async () => {
    app = await mount(<Editor />);
    await expectSound(app.container);
    // The save is announced outside the list; the mark beside the tab is for the eye.
    const list = app.container.querySelector('[role="tablist"]')!;
    expect(list.querySelector('[role="status"]')).toBeNull();
    expect(app.container.querySelector('.ide-tabs > [role="status"]')?.textContent).toBe("main.py saved");
    expect(await press(app.container, "Open files", "ArrowRight")).toBe("🐍 rules.py");
    expect(app.container.querySelector("#editor-tabpanel")?.getAttribute("aria-labelledby")).toBe("editor-tab-1");
    await expectSound(app.container);
    expect(await press(app.container, "Open files", "ArrowLeft")).toMatch(/main\.py$/);
    expect(await press(app.container, "Open files", "End")).toMatch(/notes\.md$/);
  });
});
