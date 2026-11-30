import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/**
 * Work offline: one switch, off by default, that stops every request the app itself makes to the network. The learner
 * sees it the other way round, as Network connection in Settings > Data and Network Connection in Options. The refusal is made in Rust, where each request starts (src-tauri/src/offline.rs), and
 * the choice is kept there too, so it holds from the first moment of a launch; this module reads and sets it, and
 * recognises the reason a refused action fails with, so the place the action started can say it plainly.
 */

/** The opening of every refusal, as offline.rs writes it (OFFLINE_PREFIX). */
export const OFFLINE_PREFIX = "Network connection is turned off.";

/** The plain reason when `err` is the switch's refusal, otherwise null. */
export function offlineReason(err: unknown): string | null {
  const text = String(err);
  const at = text.indexOf(OFFLINE_PREFIX);
  return at >= 0 ? text.slice(at) : null;
}

const isTauri = () =>
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

/** The switch, read once from the backend and set through it. Outside the desktop app it is window state alone. */
export function useWorkOffline() {
  const [workOffline, setState] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  useEffect(() => {
    if (!isTauri()) return;
    let live = true;
    invoke<boolean>("get_work_offline")
      .then((on) => live && setState(on))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const setWorkOffline = useCallback((on: boolean) => {
    setState(on);
    setSaveError(null);
    if (!isTauri()) return;
    // The backend applies the switch before it saves it, so a failed save still leaves it as chosen for this launch.
    invoke<boolean>("set_work_offline", { on }).catch((e: unknown) => setSaveError(String(e)));
  }, []);
  return { workOffline, setWorkOffline, saveError };
}
