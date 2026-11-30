import { useEffect, useRef } from "react";
import type { ToolchainManifest } from "../../flows/toolchain";
import { onWorkspaceSaved } from "../app/workspaceSaves";
import { codemapInFlight, hasCodeMap, indexWorkspace, noteCodeMapSave, saveUncovered } from "./codemap";

/**
 * The code map's index kept up to date in the background: a short while after the learner last saves a Python file,
 * the workspace is indexed again, so the map's next answer does not wait on reading what changed.
 *
 * The rules: a burst of saves is one run, `delayMs` after the last of them; one run at a time, and saves during a run
 * ask for exactly one more, after it; nothing starts while `isBusy` says a program, a test or another code map
 * command is running (each would contend with the index for the sandbox and its files), and the start is tried again
 * `busyRetryMs` later instead; when the start is due and `needed` says another command has already started since the
 * last save (a `where`, or the after-run of a test run, each of which indexes first), the save is covered and nothing
 * runs; a run that fails is logged and otherwise silent, the learner never sees it.
 */
export interface IndexScheduler {
  /** A file was saved. */
  saved(): void;
  /** Stop: a pending start is dropped and a running index finishes unobserved. */
  dispose(): void;
}

export interface IndexSchedulerOptions {
  run: () => Promise<unknown>;
  isBusy?: () => boolean;
  /** False when a command started since the last save already brings the index up to date. */
  needed?: () => boolean;
  delayMs?: number;
  busyRetryMs?: number;
  log?: (message: string, err: unknown) => void;
}

export const INDEX_DELAY_MS = 2000;

export function createIndexScheduler({
  run,
  isBusy = () => false,
  needed = () => true,
  delayMs = INDEX_DELAY_MS,
  busyRetryMs = INDEX_DELAY_MS,
  log = (message, err) => console.warn(message, err),
}: IndexSchedulerOptions): IndexScheduler {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  let again = false;
  let disposed = false;

  const arm = (ms: number) => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(fire, ms);
  };

  function fire() {
    timer = undefined;
    if (disposed) return;
    if (isBusy()) {
      arm(busyRetryMs);
      return;
    }
    if (!needed()) return;
    running = true;
    let started: Promise<unknown>;
    try {
      started = Promise.resolve(run());
    } catch (err) {
      started = Promise.reject(err);
    }
    void started
      .catch((err) => log("The code map's background index failed:", err))
      .finally(() => {
        running = false;
        if (again && !disposed) {
          again = false;
          arm(delayMs);
        }
      });
  }

  return {
    saved() {
      if (disposed) return;
      if (running) again = true;
      else arm(delayMs);
    },
    dispose() {
      disposed = true;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    },
  };
}

/** Files whose save changes what the map knows: the learner's Python. */
export function indexesFile(path: string): boolean {
  return /\.pyi?$/i.test(path);
}

/**
 * Index the workspace in the background after Python saves, for a pack that declares the `codemap` command. `isBusy`
 * says whether a program, test or debug session is running; it is read when a start is due, never captured.
 */
export function useBackgroundIndex(toolchain: ToolchainManifest | null | undefined, isBusy: () => boolean): void {
  const toolchainRef = useRef(toolchain);
  const busyRef = useRef(isBusy);
  useEffect(() => {
    toolchainRef.current = toolchain;
    busyRef.current = isBusy;
  });
  const enabled = hasCodeMap(toolchain);
  useEffect(() => {
    if (!enabled) return;
    const scheduler = createIndexScheduler({
      run: () => {
        const current = toolchainRef.current;
        return current && hasCodeMap(current) ? indexWorkspace(current) : Promise.resolve();
      },
      isBusy: () => busyRef.current() || codemapInFlight() > 0,
      needed: saveUncovered,
    });
    const stop = onWorkspaceSaved((path) => {
      if (!indexesFile(path)) return;
      noteCodeMapSave();
      scheduler.saved();
    });
    return () => {
      stop();
      scheduler.dispose();
    };
  }, [enabled]);
}
