/**
 * Keyboard shortcuts and palette entries, derived from the menu table (menus.json).
 *
 * Help > Keyboard Shortcuts and the command palette both read the table the native menu bar is built
 * from, so neither can show a key the menu does not carry, or miss an action the menu offers.
 */

import type { Command as PaletteCommand } from "../a11y/commandPalette";
import {
  MENU_TABLE,
  acceleratorFor,
  dispatchMenuAction,
  menuActions,
  type Accelerator,
  type BuildFacts,
  type MenuHandlers,
  type MenuTable,
  type Platform,
} from "./menuTable";

const MAC_MODIFIERS: Record<string, string> = {
  cmdorctrl: "⌘",
  commandorcontrol: "⌘",
  cmd: "⌘",
  command: "⌘",
  super: "⌘",
  meta: "⌘",
  ctrl: "⌃",
  control: "⌃",
  shift: "⇧",
  alt: "⌥",
  option: "⌥",
};
const OTHER_MODIFIERS: Record<string, string> = {
  cmdorctrl: "Ctrl",
  commandorcontrol: "Ctrl",
  ctrl: "Ctrl",
  control: "Ctrl",
  cmd: "Super",
  command: "Super",
  super: "Super",
  meta: "Super",
  shift: "Shift",
  alt: "Alt",
  option: "Alt",
};
// The Mac's menus print modifiers in this order, whatever order the accelerator names them in.
const MAC_ORDER = ["⌃", "⌥", "⇧", "⌘"];

/** An accelerator as the platform's own menus print it: "⌘⇧K" on a Mac, "Ctrl+Shift+K" elsewhere. */
export function formatAccelerator(accel: Accelerator, platform: Platform): string {
  const parts = acceleratorFor(accel, platform).split("+");
  // "CmdOrCtrl++" splits into a trailing empty pair: the key is "+" itself.
  const key = parts[parts.length - 1] === "" ? "+" : parts[parts.length - 1];
  const mods = parts.slice(0, parts[parts.length - 1] === "" ? -2 : -1);
  const keyText = key === "Enter" && platform === "mac" ? "↩" : key.length === 1 ? key.toUpperCase() : key;
  if (platform === "mac") {
    const symbols = mods.map((m) => MAC_MODIFIERS[m.toLowerCase()] ?? m);
    symbols.sort((a, b) => MAC_ORDER.indexOf(a) - MAC_ORDER.indexOf(b));
    return symbols.join("") + keyText;
  }
  return [...mods.map((m) => OTHER_MODIFIERS[m.toLowerCase()] ?? m), keyText].join("+");
}

export interface ShortcutRow {
  label: string;
  keys: string;
}

export interface ShortcutGroup {
  title: string;
  rows: ShortcutRow[];
}

/**
 * Help > Keyboard Shortcuts: every menu item that has an accelerator, grouped by menu, then the keys the
 * webview handles itself (the command palette, saving in the editor).
 */
export function shortcutGroups(platform: Platform, t: MenuTable = MENU_TABLE, opts: BuildFacts = {}): ShortcutGroup[] {
  const groups: ShortcutGroup[] = [];
  for (const action of menuActions(t, opts)) {
    if (!action.accelerator) continue;
    const [title, ...submenus] = action.path.split(" > ");
    let g = groups.find((x) => x.title === title);
    if (!g) groups.push((g = { title, rows: [] }));
    // "Text Size: Larger": an item in a submenu is named with it, or "Larger" says nothing.
    const label = [...submenus, action.label.replace(/…$/, "")].join(": ");
    g.rows.push({ label, keys: formatAccelerator(action.accelerator, platform) });
  }
  groups.push({
    title: "Anywhere in the window",
    rows: t.webviewShortcuts.map((s) => ({ label: s.label, keys: formatAccelerator(s.accelerator, platform) })),
  });
  return groups;
}

/** The shortcut of one menu item, formatted, or undefined when it has none (or is not in this build). */
export function menuShortcut(id: string, platform: Platform, t: MenuTable = MENU_TABLE): string | undefined {
  const accel = menuActions(t).find((a) => a.id === id)?.accelerator;
  return accel ? formatAccelerator(accel, platform) : undefined;
}

/**
 * The menu's actions as command palette entries, so the palette and the menu bar offer the same things.
 * Native items (quit, full screen) and items with no handler in this window are left out; the hint names
 * the menu and the shortcut, which is how a palette user learns the key.
 */
export function menuPaletteCommands(
  handlers: MenuHandlers,
  platform: Platform,
  opts: BuildFacts & {
    /** The menu's enabled state: a greyed-out item is not offered. */
    enabled?: Partial<Record<string, boolean>>;
    /** Ids the palette already lists under its own entries (the reader tabs, the compile check). */
    skip?: ReadonlySet<string>;
  } = {},
  t: MenuTable = MENU_TABLE,
): PaletteCommand[] {
  return menuActions(t, opts)
    .filter((a) => !a.native && handlers[a.id] && opts.enabled?.[a.id] !== false && !opts.skip?.has(a.id))
    .map((a) => ({
      id: `menu-${a.id}`,
      title: a.path.includes(" > ")
        ? `${a.path.split(" > ").slice(1).join(" ")}: ${a.label}`
        : a.label.replace(/…$/, ""),
      hint: a.accelerator ? `${a.path} · ${formatAccelerator(a.accelerator, platform)}` : a.path,
      kind: "action" as const,
      keywords: [a.path.toLowerCase()],
      run: () => dispatchMenuAction(a.id, handlers),
    }));
}
