import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { refreshMentorModel } from "./modelInfo";

/**
 * Which mentor models this computer may choose among (src-tauri/src/mentor/model.rs `mentor_model_choices`). Every one
 * passed the mentor evaluation; a computer is offered the ones it has the memory and graphics for, with one of them
 * recommended and chosen until the learner picks another. The words about each model are in modelInfo.ts.
 */
export interface ModelChoices {
  /** "floor", "mid" or "full"; the floor tier runs no local model and is offered nothing. */
  tier: string;
  /** Catalogue file names, largest model first. */
  offered: string[];
  recommended: string | null;
  /** The model the mentor uses now. */
  selected: string | null;
  /** The offered files already on this computer. */
  downloaded: string[];
}

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

/** The choices, kept current, with `choose` to pick another offered model. Null outside the desktop app. */
export function useModelChoices() {
  const [choices, setChoices] = useState<ModelChoices | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!isTauri) return Promise.resolve();
    return invoke<ModelChoices>("mentor_model_choices")
      .then(setChoices)
      .catch(() => setChoices(null));
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const choose = useCallback(
    async (file: string) => {
      setPending(true);
      setError(null);
      try {
        await invoke("choose_mentor_model", { modelFile: file });
        refreshMentorModel();
      } catch (e) {
        setError(typeof e === "string" ? e : "That model could not be chosen.");
      } finally {
        await load();
        setPending(false);
      }
    },
    [load],
  );

  return { choices, choose, pending, error };
}

/** Open a model's training data documentation in the web browser (model.rs `open_model_docs`). */
export function openModelDocs(file: string, url: string) {
  if (isTauri) {
    invoke("open_model_docs", { modelFile: file }).catch(() => undefined);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}
