import { describe, expect, it, vi } from "vitest";
import appSrc from "../App.tsx?raw";
import { hasUpdater, parseCapabilities } from "../hooks/useCapabilities";
import { helpActions } from "../features/app/helpActions";
import { MENU_TABLE, dispatchMenuAction, menuActions, toolbarActions } from "./menuTable";

describe("menu event dispatch", () => {
  it("runs the handler named by the event's id, once", () => {
    const run = vi.fn();
    const other = vi.fn();
    expect(dispatchMenuAction("run.check", { "run.check": run, "run.test": other })).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
  });

  it("reports an id this window has no action for, and does nothing", () => {
    const run = vi.fn();
    expect(dispatchMenuAction("lesson.conceptMap", { "run.check": run })).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it("ignores a payload that is not an id", () => {
    const run = vi.fn();
    expect(dispatchMenuAction(undefined, { "run.check": run })).toBe(false);
    expect(dispatchMenuAction({ id: "run.check" }, { "run.check": run })).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("the menu table", () => {
  const ids = menuActions(MENU_TABLE, { updater: true }).map((a) => a.id);

  it("has the spec's menus, in order", () => {
    expect(MENU_TABLE.menus.map((m) => m.title)).toEqual(["Journeyman", "File", "Edit", "View", "Go", "Run", "Help"]);
  });

  it("names each action once and builds nothing for a todo", () => {
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain(undefined);
    expect(ids).toContain("view.theme.dark"); // inside a submenu
  });

  it("keeps every item in the store build but Check for Updates: Debug stays, for the Python debugger that runs inside the program", () => {
    // lldb is the direct build's only; App.tsx's menuEnabled disables Debug for it in the store build. The store build
    // has no updater (Apple updates it), so its Help menu has no Check for Updates.
    const store = menuActions(MENU_TABLE, { storeBuild: true, updater: true }).map((a) => a.id);
    expect(ids.filter((id) => !store.includes(id))).toEqual(["help.checkUpdates"]);
    expect(appSrc).toContain(
      '"run.debug": toolchain?.debugger === "jmdebug/1" || (!storeBuild && toolchain?.debugger === "lldb-dap")',
    );
  });

  it("leaves Check for Updates out of a build without the updater, in the menu, the toolbar and the shortcuts", () => {
    expect(menuActions().map((a) => a.id)).not.toContain("help.checkUpdates");
    expect(toolbarActions("help").map((a) => a.id)).not.toContain("help.checkUpdates");
    expect(toolbarActions("help", { updater: false }).map((a) => a.id)).not.toContain("help.checkUpdates");
    expect(helpActions({}, false).map((a) => a.id)).not.toContain("help.checkUpdates");
    expect(helpActions({}, false, true).map((a) => a.id)).toContain("help.checkUpdates");
    expect(helpActions({}, true, true).map((a) => a.id)).not.toContain("help.checkUpdates");
    expect(toolbarActions("help", { updater: true }).map((a) => a.id)).toContain("help.checkUpdates");
    expect(hasUpdater(parseCapabilities({ enabled: [], locked: [] }))).toBe(false);
    expect(hasUpdater(parseCapabilities({ enabled: [], locked: [], updater: true }))).toBe(true);
  });

  // An item the menu shows but the window cannot act on is a dead control. Native items are Rust's.
  it("gives every webview action a handler in App.tsx", () => {
    const missing = menuActions(MENU_TABLE, { updater: true })
      .filter((a) => !a.native)
      .filter((a) => !appSrc.includes(`"${a.id}": () =>`) && !appSrc.includes(`"${a.id}": (`));
    expect(missing.map((a) => a.id)).toEqual([]);
  });
});
