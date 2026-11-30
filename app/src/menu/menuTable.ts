/**
 * The menu table, read by the webview.
 *
 * `menus.json` is the one list of menu items. The Rust shell builds the native menu bar from it
 * (src-tauri/src/menu.rs) and this module derives the rest from it: the event dispatch that turns a
 * chosen item into an action, the Keyboard Shortcuts view, and the command palette's action entries.
 * A shortcut therefore cannot be listed with one key and bound to another; changing a key in the table
 * changes both.
 */

import table from "./menus.json";

export type Accelerator = string | { mac: string; other: string };

export type ToolbarGroup = "run" | "options" | "help";

/** One table entry, with exactly one kind: separator, predefined, submenu, todo, or an action (`id`). */
export interface MenuItemSpec {
  id?: string;
  label?: string;
  accelerator?: Accelerator;
  check?: boolean;
  /** Handled in Rust (quit, full screen); the webview never receives it. */
  native?: boolean;
  /** Left out of the Mac App Store build. */
  directOnly?: boolean;
  /** Left out of a build compiled without the `updater` feature, which has nothing behind the item. */
  updaterOnly?: boolean;
  /** The toolbar group that also shows this item: run, options or help. */
  toolbar?: ToolbarGroup;
  separator?: boolean;
  predefined?: string;
  submenu?: string;
  items?: MenuItemSpec[];
  todo?: string;
}

export interface MenuSpec {
  id: string;
  title: string;
  items: MenuItemSpec[];
}

export interface MenuTable {
  menus: MenuSpec[];
  webviewShortcuts: { label: string; accelerator: Accelerator }[];
}

export const MENU_TABLE: MenuTable = table as MenuTable;

/** The Tauri event the shell emits when a menu item is chosen; the payload is the item id. */
export const MENU_EVENT = "menu";

/** What this build is, as the backend reports it (`CapabilitiesManifest.store_build` and `.updater`). */
export interface BuildFacts {
  storeBuild?: boolean;
  /** The build has the updater. Left out means it does not, so an updaterOnly item stays hidden. */
  updater?: boolean;
}

export type Platform = "mac" | "other";

export function currentPlatform(): Platform {
  if (typeof navigator === "undefined") return "other";
  return /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? "mac" : "other";
}

/** One action item, flattened out of its menu (and submenu) with the path a learner would follow. */
export interface MenuAction {
  id: string;
  label: string;
  /** "View", or "View > Theme" for an item in a submenu. */
  path: string;
  accelerator?: Accelerator;
  check: boolean;
  native: boolean;
  toolbar?: ToolbarGroup;
}

/** Every action item this build shows, in menu order. Todos build nothing; the store build drops directOnly and a build without the updater drops
 *  updaterOnly. */
export function menuActions(t: MenuTable = MENU_TABLE, opts: BuildFacts = {}): MenuAction[] {
  const out: MenuAction[] = [];
  const walk = (items: MenuItemSpec[], path: string) => {
    for (const item of items) {
      if (item.todo || (opts.storeBuild && item.directOnly) || (item.updaterOnly && !opts.updater)) continue;
      if (item.submenu) walk(item.items ?? [], `${path} > ${item.submenu}`);
      else if (item.id && !item.separator && !item.predefined) {
        out.push({
          id: item.id,
          label: item.label ?? item.id,
          path,
          accelerator: item.accelerator,
          check: item.check === true,
          native: item.native === true,
          toolbar: item.toolbar,
        });
      }
    }
  };
  for (const menu of t.menus) walk(menu.items, menu.title);
  return out;
}

export function acceleratorFor(accel: Accelerator, platform: Platform): string {
  return typeof accel === "string" ? accel : accel[platform];
}

export type MenuHandlers = Partial<Record<string, () => void>>;

/**
 * Run the action for a chosen menu item. Returns false when this window has no handler for the id
 * (an item for a feature this build or this pack does not have), so the caller can say so in dev.
 */
export function dispatchMenuAction(id: unknown, handlers: MenuHandlers): boolean {
  if (typeof id !== "string") return false;
  const run = handlers[id];
  if (!run) return false;
  run();
  return true;
}

/** The items a toolbar group shows, in menu order (the same filtering as the menu: todos, directOnly items in the
 *  store build and updaterOnly items in a build without the updater are left out). */
export function toolbarActions(group: ToolbarGroup, opts: BuildFacts = {}, t: MenuTable = MENU_TABLE): MenuAction[] {
  return menuActions(t, opts).filter((a) => a.toolbar === group);
}
