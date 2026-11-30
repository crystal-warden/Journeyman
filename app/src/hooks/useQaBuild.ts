import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

let asked: Promise<boolean> | null = null;

/** Whether this is a QA build (the backend's `qa-bridge` feature), asked once per app run. */
export function qaBuild(): Promise<boolean> {
  if (!isTauri) return Promise.resolve(false);
  asked ??= invoke<boolean>("qa_build").catch(() => false);
  return asked;
}

/**
 * True in a QA build. The terminal's `portfolio checkpoints` and `portfolio adopt` hand over the course's reference
 * code at act boundaries, which a learner must never be given; QA walkers still need them to
 * reach a later act, so they exist only in a QA build. False until the backend has answered, and in the browser.
 */
export function useQaBuild(): boolean {
  const [qa, setQa] = useState(false);
  useEffect(() => {
    let live = true;
    void qaBuild().then((v) => {
      if (live) setQa(v);
    });
    return () => {
      live = false;
    };
  }, []);
  return qa;
}
