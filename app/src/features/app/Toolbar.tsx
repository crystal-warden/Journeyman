import { useEffect, useRef, useState } from "react";
import {
  currentPlatform,
  toolbarActions,
  type Accelerator,
  type MenuAction,
  type Platform,
} from "../../menu/menuTable";
import { formatAccelerator } from "../../menu/shortcuts";
import { helpActions, optionsActions } from "./helpActions";

/**
 * The toolbar: built from the menu table's `toolbar` groups, so it shows only actions the menu
 * carries, with the menu's enabled and checked state and the store build's filtering. One tab stop; the arrow keys,
 * Home and End move between its controls (the WAI-ARIA toolbar pattern). It is one row: the Run group, where the
 * learner is, and one More menu button that holds the Options and Help groups as two labelled sections (the bar looked too busy otherwise). The Library is in the Options section, the Practice Record is File > Practice Record…
 * (Cmd/Ctrl+Shift+R), and the mentor's status on this device sits in the help column's header (HelpColumn.tsx).
 */
export interface ToolbarProps {
  handlers: Partial<Record<string, () => void>>;
  enabled: Record<string, boolean>;
  checked: Record<string, boolean>;
  storeBuild: boolean;
  /** The build has the updater, so Check for Updates is offered. */
  updater?: boolean;
  /** Where the learner is: the pack, the section, and the lesson step when there is one. */
  where: { pack?: string; section?: string; step?: number; steps?: number } | null;
  onWhere: () => void;
  /** How the More menu prints its shortcuts; the running platform when left out. */
  platform?: Platform;
}

const RUN_QA: Record<string, string> = {
  "run.check": "check",
  "run.debug": "debug",
  "run.run": "run",
  "run.test": "test",
  "run.stop": "stop",
};

const isOn = (enabled: Record<string, boolean>, id: string) => enabled[id] !== false;

/** Move focus among the toolbar's direct controls (not into an open menu). */
function onToolbarKey(e: React.KeyboardEvent<HTMLDivElement>) {
  if ((e.target as HTMLElement).closest('[role="menu"]')) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-toolbar-item]")];
  const i = items.indexOf(document.activeElement as HTMLElement);
  const to =
    e.key === "ArrowRight"
      ? (i + 1) % items.length
      : e.key === "ArrowLeft"
        ? (i - 1 + items.length) % items.length
        : e.key === "Home"
          ? 0
          : e.key === "End"
            ? items.length - 1
            : -1;
  if (to < 0 || i < 0) return;
  e.preventDefault();
  items.forEach((el, k) => (el.tabIndex = k === to ? 0 : -1));
  items[to].focus();
}

/** One labelled section of the More menu: a toolbar group's items under the group's name. */
interface MenuSection {
  title: string;
  actions: MenuAction[];
}

/** A section's items in runs: the items of one submenu (View > Theme) sit together under its name, the rest under none. */
function runs(actions: MenuAction[]): { title: string; items: MenuAction[] }[] {
  const out: { title: string; items: MenuAction[] }[] = [];
  for (const a of actions) {
    const title = a.path.includes(" > ") ? a.path.split(" > ").pop()! : "";
    const last = out[out.length - 1];
    if (last && last.title === title) last.items.push(a);
    else out.push({ title, items: [a] });
  }
  return out;
}

/** An accelerator as aria-keyshortcuts names it: "Meta+Shift+H" on a Mac, "Control+Shift+H" elsewhere. */
function ariaKeys(accel: Accelerator, platform: Platform): string {
  const parts = (typeof accel === "string" ? accel : accel[platform]).split("+");
  // "CmdOrCtrl++" splits into a trailing empty pair: the key is "+" itself.
  const plus = parts[parts.length - 1] === "";
  const key = plus ? "+" : parts[parts.length - 1];
  const mods = parts.slice(0, plus ? -2 : -1).map((m) => {
    const k = m.toLowerCase();
    if (k === "cmdorctrl" || k === "commandorcontrol") return platform === "mac" ? "Meta" : "Control";
    if (k === "cmd" || k === "command" || k === "super" || k === "meta") return "Meta";
    if (k === "ctrl" || k === "control") return "Control";
    if (k === "option") return "Alt";
    return m[0].toUpperCase() + m.slice(1).toLowerCase();
  });
  return [...mods, key].join("+");
}

function ToolbarMenu({
  label,
  glyph,
  sections,
  handlers,
  enabled,
  checked,
  platform,
  qa,
}: {
  label: string;
  glyph: string;
  sections: MenuSection[];
  handlers: Partial<Record<string, () => void>>;
  enabled: Record<string, boolean>;
  checked: Record<string, boolean>;
  platform: Platform;
  qa: string;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])')?.focus();
    const close = (e: MouseEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [open]);
  const choose = (a: MenuAction) => {
    if (!isOn(enabled, a.id)) return;
    setOpen(false);
    button.current?.focus();
    handlers[a.id]?.();
  };
  const onMenuKey = (e: React.KeyboardEvent) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const to =
      e.key === "ArrowDown"
        ? (i + 1) % items.length
        : e.key === "ArrowUp"
          ? (i - 1 + items.length) % items.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? items.length - 1
              : -1;
    if (to >= 0) {
      e.preventDefault();
      items[to].focus();
    } else if (e.key === "Escape" || e.key === "Tab") {
      setOpen(false);
      if (e.key === "Escape") {
        e.preventDefault();
        button.current?.focus();
      }
    }
  };
  // A check item in a submenu is one of a set (View > Theme): a radio. Elsewhere it is a checkbox.
  const item = (a: MenuAction, inSubmenu: boolean) => {
    const role = a.check ? (inSubmenu ? "menuitemradio" : "menuitemcheckbox") : "menuitem";
    const keys = a.accelerator ? formatAccelerator(a.accelerator, platform) : undefined;
    return (
      <button
        key={a.id}
        type="button"
        role={role}
        tabIndex={-1}
        className="toolbar-menu-item"
        data-action={a.id}
        aria-checked={a.check ? checked[a.id] === true : undefined}
        aria-disabled={isOn(enabled, a.id) ? undefined : true}
        aria-keyshortcuts={a.accelerator ? ariaKeys(a.accelerator, platform) : undefined}
        onClick={() => choose(a)}
      >
        <span className="toolbar-menu-check" aria-hidden="true">
          {a.check && checked[a.id] ? "✓" : ""}
        </span>
        <span className="toolbar-menu-label">{a.label}</span>
        {keys && (
          <span className="toolbar-menu-keys" aria-hidden="true">
            {keys}
          </span>
        )}
      </button>
    );
  };
  return (
    <div className="toolbar-menu">
      {/* The glyph always shows, the word where there is room; the name is the word either way. */}
      <button
        ref={button}
        type="button"
        className="btn toolbar-btn toolbar-menu-btn"
        data-toolbar-item
        data-qa={qa}
        tabIndex={-1}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span className="toolbar-menu-glyph" aria-hidden="true">
          {glyph}
        </span>
        <span className="toolbar-menu-word" aria-hidden="true">
          {label}
        </span>
      </button>
      {open && (
        <div ref={menu} role="menu" aria-label={label} className="toolbar-menu-list" onKeyDown={onMenuKey}>
          {sections.map((sec) => (
            <div
              key={sec.title}
              role="group"
              aria-label={sec.title}
              className="toolbar-menu-section"
              data-section={sec.title}
            >
              <div className="toolbar-menu-heading" aria-hidden="true">
                {sec.title}
              </div>
              {runs(sec.actions).map((run, ri) =>
                run.title ? (
                  <div key={ri} role="group" aria-label={run.title} className="toolbar-menu-run">
                    <div className="toolbar-menu-subheading" aria-hidden="true">
                      {run.title}
                    </div>
                    {run.items.map((a) => item(a, true))}
                  </div>
                ) : (
                  run.items.map((a) => item(a, false))
                ),
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function Toolbar(p: ToolbarProps) {
  const run = toolbarActions("run", { storeBuild: p.storeBuild, updater: p.updater }).filter((a) => p.handlers[a.id]);
  const more: MenuSection[] = [
    { title: "Options", actions: optionsActions(p.enabled, p.storeBuild, p.updater) },
    { title: "Help", actions: helpActions(p.enabled, p.storeBuild, p.updater) },
  ].filter((sec) => sec.actions.length > 0);
  const where = p.where;
  const whereText = where
    ? [where.pack, where.section].filter(Boolean).join(" › ") +
      (where.step && where.steps ? ` · Step ${where.step} of ${where.steps}` : "")
    : "No pack open";
  // One tab stop: the first control takes Tab; the arrow keys move from there.
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>("[data-toolbar-item]") ?? [])];
    if (!items.some((el) => el.tabIndex === 0) && items[0]) items[0].tabIndex = 0;
  });
  return (
    <div ref={ref} className="app-toolbar" role="toolbar" aria-label="Journeyman toolbar" onKeyDown={onToolbarKey}>
      <div role="group" aria-label="Run" className="toolbar-group">
        {run.map((a) => (
          <button
            key={a.id}
            type="button"
            className={`btn toolbar-btn${a.id === "run.run" ? " btn-primary" : ""}`}
            data-toolbar-item
            tabIndex={-1}
            data-qa={RUN_QA[a.id]}
            aria-disabled={isOn(p.enabled, a.id) ? undefined : true}
            title={
              a.accelerator
                ? `${a.label} (${typeof a.accelerator === "string" ? a.accelerator.replace("CmdOrCtrl", "Ctrl/⌘") : ""})`
                : a.label
            }
            onClick={() => {
              if (isOn(p.enabled, a.id)) p.handlers[a.id]?.();
            }}
          >
            {a.label}
          </button>
        ))}
      </div>
      <div role="group" aria-label="Where you are" className="toolbar-group toolbar-where">
        <button
          type="button"
          className="btn toolbar-btn toolbar-where-btn"
          data-toolbar-item
          tabIndex={-1}
          data-qa="toolbar-where"
          title="Jump to a section"
          onClick={p.onWhere}
        >
          {whereText}
        </button>
      </div>
      <ToolbarMenu
        label="More"
        glyph="⋯"
        qa="toolbar-more"
        sections={more}
        handlers={p.handlers}
        enabled={p.enabled}
        checked={p.checked}
        platform={p.platform ?? currentPlatform()}
      />
    </div>
  );
}
