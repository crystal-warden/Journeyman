import { describe, expect, it, vi } from "vitest";
import { menuActions, type MenuTable } from "./menuTable";
import { formatAccelerator, menuPaletteCommands, menuShortcut, shortcutGroups } from "./shortcuts";

describe("formatting an accelerator", () => {
  it("prints it the way each platform's menus do", () => {
    expect(formatAccelerator("CmdOrCtrl+Shift+K", "mac")).toBe("⇧⌘K");
    expect(formatAccelerator("CmdOrCtrl+Shift+K", "other")).toBe("Ctrl+Shift+K");
    expect(formatAccelerator("CmdOrCtrl+,", "mac")).toBe("⌘,");
    expect(formatAccelerator("CmdOrCtrl+Enter", "mac")).toBe("⌘↩");
    expect(formatAccelerator("CmdOrCtrl++", "other")).toBe("Ctrl++");
  });

  it("orders Mac modifiers as the Mac does and picks the platform's key when they differ", () => {
    const fullScreen = { mac: "Ctrl+Super+F", other: "F11" };
    expect(formatAccelerator(fullScreen, "mac")).toBe("⌃⌘F");
    expect(formatAccelerator(fullScreen, "other")).toBe("F11");
    expect(formatAccelerator("Shift+CmdOrCtrl+Alt+P", "mac")).toBe("⌥⇧⌘P");
  });
});

describe("Help > Keyboard Shortcuts", () => {
  const groups = shortcutGroups("mac");
  const rows = groups.flatMap((g) => g.rows);

  it("lists every accelerator the menu table carries, once, under its menu", () => {
    const withKeys = menuActions().filter((a) => a.accelerator);
    expect(rows.length).toBe(withKeys.length + 3); // plus the webview's own keys
    expect(new Set(rows.map((r) => r.keys)).size).toBe(rows.length);
    expect(groups.map((g) => g.title)).toEqual([
      "Journeyman",
      "File",
      "Edit",
      "View",
      "Go",
      "Run",
      "Anywhere in the window",
    ]);
    expect(groups.find((g) => g.title === "Run")!.rows).toContainEqual({ label: "Check", keys: "⌘B" });
    expect(groups.find((g) => g.title === "Journeyman")!.rows).toContainEqual({ label: "Settings", keys: "⌘," });
    expect(groups.find((g) => g.title === "View")!.rows).toContainEqual({ label: "Text Size: Larger", keys: "⌘=" });
  });

  it("cannot drift from the menu: a key changed in the table changes in the list", () => {
    const t: MenuTable = {
      menus: [
        { id: "run", title: "Run", items: [{ id: "run.check", label: "Check", accelerator: "CmdOrCtrl+Shift+B" }] },
      ],
      webviewShortcuts: [],
    };
    expect(shortcutGroups("other", t)[0].rows).toEqual([{ label: "Check", keys: "Ctrl+Shift+B" }]);
    expect(menuShortcut("run.check", "other", t)).toBe("Ctrl+Shift+B");
  });
});

describe("the command palette's menu actions", () => {
  const handlers = Object.fromEntries(menuActions().map((a) => [a.id, vi.fn()]));

  it("offers every action the menu offers, with its shortcut, and runs the same handler", () => {
    const cmds = menuPaletteCommands(handlers, "mac");
    const webviewActions = menuActions().filter((a) => !a.native);
    expect(cmds.map((c) => c.id)).toEqual(webviewActions.map((a) => `menu-${a.id}`));
    const check = cmds.find((c) => c.id === "menu-run.check")!;
    expect(check.hint).toBe("Run · ⌘B");
    check.run();
    expect(handlers["run.check"]).toHaveBeenCalledTimes(1);
    expect(cmds.find((c) => c.id === "menu-view.theme.dark")!.title).toBe("Theme: Dark");
  });

  it("leaves out what is greyed out, what this window cannot do, and what the palette already lists", () => {
    const ids = menuPaletteCommands({ ...handlers, "lesson.conceptMap": undefined }, "other", {
      enabled: { "run.test": false },
      skip: new Set(["view.reader"]),
    }).map((c) => c.id);
    expect(ids).not.toContain("menu-run.test");
    expect(ids).not.toContain("menu-lesson.conceptMap");
    expect(ids).not.toContain("menu-view.reader");
    expect(ids).not.toContain("menu-app.quit"); // handled in Rust
    expect(ids).toContain("menu-app.settings");
  });
});
