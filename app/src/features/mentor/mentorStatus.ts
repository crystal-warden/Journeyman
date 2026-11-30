import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/**
 * The mentor's one status, as the app reports it (src-tauri/src/mentor/status.rs): the command `mentor_status` answers
 * it and the event `mentor-status` carries it at every transition, so the window shows what is true now and not what
 * was true when it last asked.
 */
export type MentorStatus =
  | { state: "not_downloaded" }
  | { state: "downloading"; percent: number }
  | { state: "starting"; model?: string | null }
  | { state: "ready"; model?: string | null }
  | {
      state: "stopped";
      /** "server_missing": llama-server is no longer where the app expects it (likely antivirus). "exited": it ran and ended. */
      reason: "server_missing" | "exited";
      model?: string | null;
      server_path: string;
    };

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

/** The status in a few words, for the help column's header. */
export function statusLabel(status: MentorStatus): string {
  switch (status.state) {
    case "not_downloaded":
      return "Mentor: not downloaded";
    case "downloading":
      return `Mentor: downloading ${Math.round(status.percent)}%`;
    case "starting":
      return "Mentor: starting…";
    case "ready":
      return status.model ? `Mentor: ready (${status.model})` : "Mentor: ready";
    case "stopped":
      return "Mentor: stopped";
  }
}

/** The file the app looks for, by name, from the path it reports. */
function serverFileName(path: string): string {
  return path.split(/[\\/]/).pop() || "llama-server";
}

/**
 * What the mentor says when its server is stopped and the model is on disk. It never offers the download, because the
 * model is here; it says what may have happened and what to do, and never suggests turning antivirus software off.
 */
export function stoppedNotice(status: Extract<MentorStatus, { state: "stopped" }>): string {
  const file = serverFileName(status.server_path);
  if (status.reason === "server_missing") {
    return (
      "The mentor's server was stopped, possibly by antivirus software, which may have quarantined it. " +
      `Restore the file named ${file} (${status.server_path}) from your antivirus software's quarantine and add an exception for it, then restart Journeyman. ` +
      "The mentor's model is already on this computer, so nothing needs to be downloaded."
    );
  }
  return (
    "The mentor's server stopped. The mentor's model is already on this computer, so nothing needs to be downloaded. " +
    "Try again to start the server."
  );
}

/** The status the app reports now and at every change; null until it first answers, and always null outside the app. */
export function useMentorStatus(): MentorStatus | null {
  const [status, setStatus] = useState<MentorStatus | null>(null);
  useEffect(() => {
    if (!isTauri) return;
    // A listener that resolves after cleanup is removed at once (StrictMode runs this effect twice).
    let cancelled = false;
    let off: (() => void) | null = null;
    void listen<MentorStatus>("mentor-status", (event) => setStatus(event.payload)).then((fn) =>
      cancelled ? fn() : (off = fn),
    );
    invoke<MentorStatus>("mentor_status")
      // An event that arrived first is newer than this answer.
      .then((s) => setStatus((now) => now ?? s))
      .catch(() => undefined);
    return () => {
      cancelled = true;
      off?.();
    };
  }, []);
  return status;
}
