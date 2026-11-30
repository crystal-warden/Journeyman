// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act } from "react";
import { mount, violations } from "../../a11y/axeRender";
import { RemovePackDialog } from "./RemovePackDialog";
import { Library } from "./Library";
import { formatBytes, notRemovableReason, removePack } from "./removePack";
import { LAST_PACK_STORAGE_KEY, type InstalledPack } from "../../content/packLoader";
import { flushFlowProgress, readFlowProgress, saveFlowPosition } from "../../flows/flowProgress";
import { isQuizSetComplete, markQuizSetComplete } from "../../flows/quizSetState";
import { noteReading, readingReach, setWorkingAnchor, workingAnchor } from "../../portfolio/workingLesson";
import { getChapterPacing, logReadingTime } from "../../utils/timeSeriesPacing";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const installed: InstalledPack = {
  id: "python",
  name: "Python",
  version: "1.0.0",
  lessons: 3,
  baseUrl: "jmpack://localhost/python",
};
const placed: InstalledPack = { id: "rust-book", name: "The Rust Book", version: "1.0.0", baseUrl: "/packs/rust-book" };

const key = (k: string) => new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true });
const tab = (shift = false) =>
  new KeyboardEvent("keydown", { key: "Tab", shiftKey: shift, bubbles: true, cancelable: true });
const noop = () => {};

beforeEach(() => {
  invoke.mockReset();
  localStorage.clear();
});

describe("the Remove dialog", () => {
  it("says what goes and what stays, with the work checkbox unticked and Cancel focused first", async () => {
    const { container, unmount } = await mount(
      <RemovePackDialog pack={installed} bytes={410 * 1024 * 1024} onCancel={noop} onRemove={async () => {}} />,
    );
    const dialog = container.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)?.textContent).toBe("Remove Python");
    const text = container.textContent ?? "";
    expect(text).toContain("Removes Python (410 MB): its reading, lessons, study material and toolchain.");
    expect(text).toContain("Your Practice Record is kept.");
    expect(text).toContain("You can install it again from its file.");
    const box = container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(box.checked).toBe(false);
    expect(box.closest("label")?.textContent).toBe("Also delete my work and progress for this pack");
    const buttons = [...container.querySelectorAll("button")].map((b) => b.textContent);
    expect(buttons).toEqual(["Cancel", "Remove"]);
    expect(document.activeElement?.textContent).toBe("Cancel");
    // In page order the checkbox comes first and Remove last. jsdom has no default Tab behaviour, so the trap's wrap is
    // what is checked: Tab from Remove wraps to the checkbox, and Shift+Tab from the checkbox back to Remove.
    (container.querySelectorAll("button")[1] as HTMLElement).focus();
    await act(async () => void document.activeElement!.dispatchEvent(tab()));
    expect(document.activeElement).toBe(box);
    await act(async () => void document.activeElement!.dispatchEvent(tab(true)));
    expect(document.activeElement?.textContent).toBe("Remove");
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("cancels on Escape and returns focus to what opened it", async () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    const onCancel = vi.fn();
    const { unmount } = await mount(
      <RemovePackDialog pack={installed} bytes={null} onCancel={onCancel} onRemove={async () => {}} />,
    );
    await act(async () => void window.dispatchEvent(key("Escape")));
    expect(onCancel).toHaveBeenCalledTimes(1);
    await unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("passes the checkbox to Remove, and shows a failure in plain words", async () => {
    const onRemove = vi.fn(async () => {
      throw "Could not remove python: busy";
    });
    const { container, unmount } = await mount(
      <RemovePackDialog pack={installed} bytes={null} onCancel={noop} onRemove={onRemove} />,
    );
    expect(container.textContent).toContain("Removes Python: its reading");
    await act(async () => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
    await act(async () => container.querySelectorAll("button")[1].click());
    expect(onRemove).toHaveBeenCalledWith(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toBe(
      "Python was not removed. Could not remove python: busy",
    );
    await unmount();
  });
});

describe("which packs offer Remove", () => {
  it("offers it for a pack installed in app data, and names the others", () => {
    expect(notRemovableReason(installed, null)).toBeNull();
    expect(notRemovableReason(installed, { bytes: 1, work_bytes: 0, bundled: true, installed: true })).toBe(
      "Built into the app",
    );
    expect(notRemovableReason(placed, null, true)).toBe("Placed for development");
    expect(notRemovableReason(placed, null, false)).toBe("Built into the app");
    expect(notRemovableReason({ id: "x", name: "X" }, null, true)).toBe("Placed for development");
  });

  it("formats sizes as a person reads them", () => {
    expect(formatBytes(0)).toBe("0 bytes");
    expect(formatBytes(1)).toBe("1 byte");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(410 * 1024 * 1024)).toBe("410 MB");
    expect(formatBytes(1.25 * 1024 ** 3)).toBe("1.3 GB");
  });

  it("shows Remove… on an installed pack's card and a label on a placed one, and announces the result", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "pack_size") return { bytes: 5 * 1024 * 1024, work_bytes: 0, bundled: false, installed: true };
      if (cmd === "remove_pack") return 5 * 1024 * 1024;
      return null;
    });
    const onPackRemoved = vi.fn();
    const { container, unmount } = await mount(
      <Library
        installedPacks={[installed, placed]}
        currentPackId={null}
        onSelectPack={noop}
        onClose={noop}
        onPackRemoved={onPackRemoved}
      />,
    );
    await act(async () => {});
    const removeButton = container.querySelector<HTMLButtonElement>('[data-qa="remove-pack-python"]')!;
    expect(removeButton.textContent).toBe("Remove…");
    expect(container.querySelector('[data-qa="remove-pack-rust-book"]')).toBeNull();
    expect(container.querySelector('[data-qa="pack-origin-rust-book"]')?.textContent).toBe("Placed for development");
    expect(await violations(container)).toEqual([]);
    await act(async () => removeButton.click());
    const dialog = document.querySelector('[data-qa="remove-pack-dialog-python"]')!;
    expect(dialog.textContent).toContain("Removes Python (5 MB)");
    expect(await violations(dialog as HTMLElement)).toEqual([]);
    await act(async () => document.querySelector<HTMLButtonElement>('[data-qa="remove-pack-confirm-python"]')!.click());
    expect(invoke).toHaveBeenCalledWith("remove_pack", { packId: "python", deleteWork: false });
    expect(document.querySelector('[data-qa="remove-pack-dialog-python"]')).toBeNull();
    const note = container.querySelector('[data-qa="library-removed-note"]')!;
    expect(note.getAttribute("role")).toBe("status");
    expect(note.textContent).toBe("Removed Python. Freed 5 MB.");
    expect(document.activeElement).toBe(note);
    expect(onPackRemoved).toHaveBeenCalledWith("python", false);
    await unmount();
  });

  it("closes the open pack before removing it, and keeps it when the learner says no", async () => {
    const order: string[] = [];
    invoke.mockImplementation(async (cmd: string) => {
      order.push(cmd);
      return cmd === "remove_pack" ? 10 : null;
    });
    let allow = false;
    const onCloseOpenPack = vi.fn(async () => {
      order.push("close");
      return allow;
    });
    const onPackRemoved = vi.fn();
    const { container, unmount } = await mount(
      <Library
        installedPacks={[installed]}
        currentPackId="python"
        onSelectPack={noop}
        onClose={noop}
        onCloseOpenPack={onCloseOpenPack}
        onPackRemoved={onPackRemoved}
      />,
    );
    await act(async () => {});
    const confirm = async () => {
      await act(async () => container.querySelector<HTMLButtonElement>('[data-qa="remove-pack-python"]')!.click());
      await act(async () =>
        document.querySelector<HTMLButtonElement>('[data-qa="remove-pack-confirm-python"]')!.click(),
      );
    };
    await confirm();
    expect(order).not.toContain("remove_pack");
    expect(onPackRemoved).not.toHaveBeenCalled();
    allow = true;
    await confirm();
    expect(order.indexOf("close")).toBeLessThan(order.indexOf("remove_pack"));
    expect(onPackRemoved).toHaveBeenCalledWith("python", true);
    await unmount();
  });
});

describe("removing a pack's progress", () => {
  function progressFor(pack: string) {
    saveFlowPosition(`${pack}:lesson-1`, { current: "step-2", visited: ["step-1"], docHash: "h" });
    flushFlowProgress();
    markQuizSetComplete(`${pack}@1.0.0:quiz-1`);
    markQuizSetComplete(`${pack}:quiz-2`);
    setWorkingAnchor(pack, "lesson-1");
    noteReading(pack, "lesson-1", ["lesson-1"]);
    logReadingTime(`${pack}:lesson-1`, 30);
  }
  function has(pack: string) {
    return {
      flow: `${pack}:lesson-1` in readFlowProgress(),
      quizVersioned: isQuizSetComplete(`${pack}@1.0.0:quiz-1`),
      quiz: isQuizSetComplete(`${pack}:quiz-2`),
      anchor: workingAnchor(pack) !== null,
      reach: readingReach(pack) !== null,
      reading: getChapterPacing(`${pack}:lesson-1`).totalActiveSeconds > 0,
    };
  }
  const all = { flow: true, quizVersioned: true, quiz: true, anchor: true, reach: true, reading: true };
  const none = { flow: false, quizVersioned: false, quiz: false, anchor: false, reach: false, reading: false };

  it("keeps it when the box is not ticked, and clears only that pack's when it is", async () => {
    invoke.mockResolvedValue(0);
    progressFor("python");
    progressFor("rust-book");
    localStorage.setItem(LAST_PACK_STORAGE_KEY, "python");
    await removePack("python", false);
    expect(has("python")).toEqual(all);
    // The remembered choice names a pack that is gone either way.
    expect(localStorage.getItem(LAST_PACK_STORAGE_KEY)).toBeNull();
    await removePack("python", true);
    expect(invoke).toHaveBeenLastCalledWith("remove_pack", { packId: "python", deleteWork: true });
    expect(has("python")).toEqual(none);
    expect(has("rust-book")).toEqual(all);
  });

  it("clears nothing when the backend refuses", async () => {
    invoke.mockRejectedValue("python is built into the app, so it cannot be removed.");
    progressFor("python");
    await expect(removePack("python", true)).rejects.toContain("built into the app");
    expect(has("python")).toEqual(all);
  });
});
