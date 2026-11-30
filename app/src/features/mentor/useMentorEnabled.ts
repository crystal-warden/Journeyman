import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

/**
 * Whether the reader has turned the local AI mentor on. The app saves the choice (mentor/enabled.rs) and starts or stops
 * the model server with it. A fresh install starts with it off, and so does the dev browser, which has no backend to ask.
 * Turning it on starts a model already on disk and downloads nothing: the download stays its own step.
 */
export function useMentorEnabled(): { enabled: boolean; setEnabled: (on: boolean) => void } {
  const [enabled, setState] = useState(false);
  useEffect(() => {
    let live = true;
    invoke<boolean>("get_mentor_enabled")
      .then((on) => {
        if (live) setState(on === true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const setEnabled = useCallback((on: boolean) => {
    setState(on);
    invoke("set_mentor_enabled", { enabled: on }).catch(() => setState(!on));
  }, []);
  return { enabled, setEnabled };
}
