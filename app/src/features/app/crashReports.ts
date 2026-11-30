import { invoke } from "@tauri-apps/api/core";

/**
 * The window's half of the crash reports (src-tauri/src/crash.rs). An error nothing handled, a promise rejection
 * nothing caught, or a render error the ErrorBoundary caught, is handed to Rust, which writes a report on this computer
 * with workspace paths removed. Nothing is sent: a report leaves the computer only when the learner attaches it to an
 * email of their own, from Report a Problem.
 */

/** One report on disk, as crash.rs lists it. */
export interface CrashReportFile {
  name: string;
  text: string;
}

export type WindowCrashKind = "error" | "rejection" | "render";

const isTauri = () =>
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

/** The message and stack of whatever was thrown, which need not be an Error. */
export function describeThrown(thrown: unknown): { message: string; stack: string | null } {
  if (thrown instanceof Error) return { message: `${thrown.name}: ${thrown.message}`, stack: thrown.stack ?? null };
  return { message: typeof thrown === "string" ? thrown : String(thrown), stack: null };
}

/** Hand one crash to Rust. Never throws: a report that cannot be written must not become a second error. */
export function reportWindowCrash(kind: WindowCrashKind, thrown: unknown): void {
  if (!isTauri()) return;
  const { message, stack } = describeThrown(thrown);
  invoke("record_window_crash", { kind, message, stack }).catch(() => undefined);
}

/** Listen for the window's unhandled errors and rejections, once, before the first render. */
export function installWindowCrashReporting(target: Pick<Window, "addEventListener"> = window): void {
  target.addEventListener("error", (e: ErrorEvent) => reportWindowCrash("error", e.error ?? e.message));
  target.addEventListener("unhandledrejection", (e: PromiseRejectionEvent) => reportWindowCrash("rejection", e.reason));
}

/** The time a report's file name carries, for a list a person reads: `crash-20261029-224107-123.txt`. */
export function reportTime(name: string): string {
  const m = /^crash-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(name);
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]} UTC` : name;
}
