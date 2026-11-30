// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { act, useState } from "react";
import { mount, violations } from "../../a11y/axeRender";
import { FileTree } from "./FileTree";

const FILES = ["src/main.py", "src/rules/disposition.py", "README.md", "tests/test_main.py"];

function Harness({
  onOpen,
  onDelete,
  protectedPaths,
}: {
  onOpen: (p: string) => void;
  onDelete?: (p: string) => Promise<string | null>;
  protectedPaths?: Set<string>;
}) {
  const [active, setActive] = useState("src/main.py");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  return (
    <FileTree
      files={FILES}
      activeFile={active}
      setActiveFile={(p) => {
        setActive(p);
        onOpen(p);
      }}
      isFolderExpanded={expanded}
      setIsFolderExpanded={setExpanded}
      onCreateFile={async () => null}
      onRename={async () => null}
      onDelete={onDelete ?? (async () => null)}
      protectedPaths={protectedPaths}
    />
  );
}

const items = (c: HTMLElement) => [...c.querySelectorAll<HTMLElement>('[role="treeitem"][data-path]')];
const item = (c: HTMLElement, path: string) => items(c).find((el) => el.dataset.path === path)!;
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.path;

async function press(key: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
  });
}

describe("the file tree is an ARIA tree", () => {
  it("has tree, treeitem and group roles, expansion, selection and one Tab stop", async () => {
    const { container, unmount } = await mount(<Harness onOpen={() => {}} />);
    const tree = container.querySelector('[role="tree"]')!;
    expect(tree.getAttribute("aria-label")).toBe("Project files");
    const src = item(container, "src");
    expect(src.getAttribute("aria-expanded")).toBe("true");
    expect(src.querySelector('[role="group"]')).not.toBeNull();
    expect(item(container, "src/main.py").getAttribute("aria-selected")).toBe("true");
    expect(item(container, "README.md").getAttribute("aria-selected")).toBe("false");
    expect(item(container, "src/rules/disposition.py").getAttribute("aria-level")).toBe("3");
    // The open file is the one row in the Tab order.
    expect(
      items(container)
        .filter((el) => el.tabIndex === 0)
        .map((el) => el.dataset.path),
    ).toEqual(["src/main.py"]);
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("moves with Up, Down, Home and End, and Right and Left between folders and children", async () => {
    const { container, unmount } = await mount(<Harness onOpen={() => {}} />);
    act(() => item(container, "src/main.py").focus());
    // Order: src, src/rules, src/rules/disposition.py, src/main.py, tests, tests/test_main.py, README.md
    await press("ArrowUp");
    expect(focused()).toBe("src/rules/disposition.py");
    await press("ArrowLeft");
    expect(focused()).toBe("src/rules");
    await press("ArrowLeft"); // collapses the open folder
    expect(item(container, "src/rules").getAttribute("aria-expanded")).toBe("false");
    expect(item(container, "src/rules/disposition.py")).toBeUndefined();
    await press("ArrowRight"); // expands it again
    expect(item(container, "src/rules").getAttribute("aria-expanded")).toBe("true");
    await press("ArrowRight"); // moves to its first child
    expect(focused()).toBe("src/rules/disposition.py");
    await press("Home");
    expect(focused()).toBe("src");
    await press("End");
    expect(focused()).toBe("README.md");
    await press("ArrowDown"); // stays on the last row
    expect(focused()).toBe("README.md");
    // The focused row is now the Tab stop.
    expect(
      items(container)
        .filter((el) => el.tabIndex === 0)
        .map((el) => el.dataset.path),
    ).toEqual(["README.md"]);
    await unmount();
  });

  it("opens a file with Enter and toggles a folder with Enter", async () => {
    const onOpen = vi.fn();
    const { container, unmount } = await mount(<Harness onOpen={onOpen} />);
    act(() => item(container, "README.md").focus());
    await press("Enter");
    expect(onOpen).toHaveBeenCalledWith("README.md");
    expect(item(container, "README.md").getAttribute("aria-selected")).toBe("true");
    act(() => item(container, "tests").focus());
    await press("Enter");
    expect(item(container, "tests").getAttribute("aria-expanded")).toBe("false");
    await unmount();
  });

  it("renames with F2 and asks before deleting with Delete", async () => {
    const onDelete = vi.fn(async () => null);
    const { container, unmount } = await mount(<Harness onOpen={() => {}} onDelete={onDelete} />);
    act(() => item(container, "README.md").focus());
    await press("F2");
    const input = container.querySelector<HTMLInputElement>('input[aria-label="Rename file README.md"]');
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);
    await act(async () => {
      input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(focused()).toBe("README.md"); // focus comes back to the row
    await press("Delete");
    const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]');
    expect(dialog?.textContent).toContain("README.md");
    expect(onDelete).not.toHaveBeenCalled();
    await unmount();
  });

  it("does not rename or delete a lesson's protected file from the keyboard", async () => {
    const { container, unmount } = await mount(
      <Harness onOpen={() => {}} protectedPaths={new Set(["tests/test_main.py"])} />,
    );
    act(() => item(container, "tests/test_main.py").focus());
    await press("F2");
    await press("Delete");
    expect(container.querySelector("input")).toBeNull();
    expect(document.querySelector('[role="alertdialog"], [role="dialog"]')).toBeNull();
    await unmount();
  });

  it("opens the context menu at the focused row with Shift+F10 and the Context Menu key", async () => {
    const { container, unmount } = await mount(<Harness onOpen={() => {}} />);
    act(() => item(container, "src/main.py").focus());
    await press("F10", { shiftKey: true });
    const menu = container.querySelector('[role="menu"]')!;
    expect(menu).not.toBeNull();
    const labels = [...menu.querySelectorAll('[role="menuitem"]')].map((b) => b.textContent);
    expect(labels).toEqual(["New file in src/…", "New folder in src/…", "Rename…", "Delete"]);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(container.querySelector('[role="menu"]')).toBeNull();
    act(() => item(container, "src").focus());
    await press("ContextMenu");
    expect(container.querySelector('[role="menu"]')?.textContent).toContain("New file in src/");
    await unmount();
  });

  it("a keyboard context menu event (no pointer position) opens the row's menu, not the root's", async () => {
    const { container, unmount } = await mount(<Harness onOpen={() => {}} />);
    const row = item(container, "README.md");
    await act(async () => {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 0, clientY: 0 }));
    });
    expect(container.querySelector('[role="menu"]')?.textContent).toContain("Rename…");
    await unmount();
  });
});

describe("the New file control", () => {
  function NewFileHarness({ onCreate }: { onCreate: (p: string) => Promise<string | null> }) {
    const [expanded, setExpanded] = useState<Record<string, boolean>>({});
    return (
      <FileTree
        files={FILES}
        activeFile="README.md"
        setActiveFile={() => {}}
        isFolderExpanded={expanded}
        setIsFolderExpanded={setExpanded}
        onCreateFile={onCreate}
        onRename={async () => null}
        onDelete={async () => null}
      />
    );
  }
  const button = (c: HTMLElement) => c.querySelector<HTMLButtonElement>('[data-qa="file-tree-new-file"]')!;
  const box = (c: HTMLElement) => c.querySelector<HTMLInputElement>("input")!;
  async function type(input: HTMLInputElement, text: string) {
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      set.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("is a button with a visible name, and opens a name box that takes focus", async () => {
    const { container, unmount } = await mount(<NewFileHarness onCreate={async () => null} />);
    expect(button(container).textContent).toContain("New file");
    expect(button(container).hasAttribute("aria-label")).toBe(false);
    await act(async () => button(container).click());
    expect(document.activeElement).toBe(box(container));
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("keeps the box open, focused and with its text when the button is clicked again", async () => {
    const { container, unmount } = await mount(<NewFileHarness onCreate={async () => null} />);
    await act(async () => button(container).click());
    await type(box(container), "qdesk/_");
    await act(async () => {
      button(container).focus();
    });
    expect(document.activeElement).toBe(button(container));
    await act(async () => button(container).click());
    expect(container.querySelectorAll("input")).toHaveLength(1);
    expect(document.activeElement).toBe(box(container));
    expect(box(container).value).toBe("qdesk/_");
    await unmount();
  });

  it("creates the file through onCreateFile on Enter and closes the box", async () => {
    const onCreate = vi.fn(async () => null);
    const { container, unmount } = await mount(<NewFileHarness onCreate={onCreate} />);
    await act(async () => button(container).click());
    await type(box(container), "scratch.py");
    await press("Enter");
    expect(onCreate).toHaveBeenCalledWith("scratch.py");
    expect(container.querySelector("input")).toBeNull();
    await unmount();
  });

  it("refuses a bad or existing name in plain words, announced in a polite live region, without creating", async () => {
    const onCreate = vi.fn(async () => null);
    const { container, unmount } = await mount(<NewFileHarness onCreate={onCreate} />);
    await act(async () => button(container).click());
    await type(box(container), "my file.py");
    await press("Enter");
    const live = container.querySelector('[role="status"][aria-live="polite"]')!;
    expect(live.textContent).toContain("has a character a file name here cannot use");
    expect(box(container).getAttribute("aria-invalid")).toBe("true");
    await type(box(container), "README.md");
    await press("Enter");
    expect(live.textContent).toContain("README.md already exists");
    await type(box(container), "../x.py");
    await press("Enter");
    expect(live.textContent).not.toBe("");
    expect(onCreate).not.toHaveBeenCalled();
    await unmount();
  });

  it("shows the refusal the create command returns", async () => {
    const { container, unmount } = await mount(<NewFileHarness onCreate={async () => "cannot write here"} />);
    await act(async () => button(container).click());
    await type(box(container), "ok.py");
    await press("Enter");
    expect(container.querySelector('[role="status"]')!.textContent).toBe("cannot write here");
    await unmount();
  });

  it("returns focus to the button on Escape, without the Escape reaching a parent", async () => {
    const parentEscape = vi.fn();
    const { container, unmount } = await mount(
      <div onKeyDown={(e) => e.key === "Escape" && parentEscape()}>
        <NewFileHarness onCreate={async () => null} />
      </div>,
    );
    await act(async () => button(container).click());
    await press("Escape");
    expect(container.querySelector("input")).toBeNull();
    expect(document.activeElement).toBe(button(container));
    expect(parentEscape).not.toHaveBeenCalled();
    await unmount();
  });
});
