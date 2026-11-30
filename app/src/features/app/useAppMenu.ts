import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { MENU_EVENT, dispatchMenuAction, type MenuHandlers } from "../../menu/menuTable";

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

/**
 * The webview's half of the native menu bar (src-tauri/src/menu.rs). A chosen item arrives as a `menu`
 * event carrying its id, and the handler for that id calls the action the window already has: the
 * Library, the reader tabs, the terminal's commands. The menu adds no behavior of its own.
 *
 * `enabled` and `checked` keep the menu's state in step with the window's (no Test without a test
 * command, a check mark on the current theme). `omitted` names items the open pack does not have at all (the
 * mentor's, in an edition without a mentor), which the menu bar leaves out rather than greys: the Rust side builds
 * the menu again when that set changes. All three are sent only when they change.
 */
export function useAppMenu({
  handlers,
  enabled,
  checked,
  omitted = [],
}: {
  handlers: MenuHandlers;
  enabled: Record<string, boolean>;
  checked: Record<string, boolean>;
  omitted?: readonly string[];
}) {
  // Handlers close over this render's state, so the listener reads them through a ref and is added once.
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });

  useEffect(() => {
    if (!isTauri) return;
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    void listen<string>(MENU_EVENT, (event) => {
      if (!dispatchMenuAction(event.payload, handlersRef.current) && import.meta.env.DEV) {
        console.warn(`[menu] no action for ${String(event.payload)}`);
      }
    }).then((u) => {
      if (cancelled) u();
      else unlisten = u;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  // Compared as text: the maps are rebuilt every render, and the menu needs a call only when a value moved.
  const state = menuSyncPayload(enabled, checked, omitted);
  useEffect(() => {
    if (!isTauri) return;
    invoke("menu_sync", JSON.parse(state)).catch((err) => console.warn("[menu] sync failed:", err));
  }, [state]);
}

/** What `menu_sync` is sent, as text: compared between renders so the menu is told only of a change. */
export function menuSyncPayload(
  enabled: Record<string, boolean>,
  checked: Record<string, boolean>,
  omitted: readonly string[],
): string {
  return JSON.stringify({ enabled, checked, omitted: [...omitted].sort() });
}
