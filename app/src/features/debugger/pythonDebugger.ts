import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import type { StackFrameInfo, VariableInfo } from "../../store/uiStore";

/**
 * The Python pack's debugger (jmdebug/1), from the app's side. jmdebug runs inside the learner's program on
 * sys.monitoring and speaks marked JSON lines over the run's own pipe: events on stderr, which the terminal hands here
 * instead of printing, and commands on stdin, sent with interactive_input. Nothing attaches to another process, which
 * is why the same debugger works in the Mac App Store build, a Developer ID build, Windows and Linux.
 */

export const MARK = "\x1ejmdebug ";

export interface PyFrame extends StackFrameInfo {
  locals_ref: number;
}

export interface WatchValue {
  expr: string;
  value?: string;
  type?: string;
  error?: string;
}

export type PyEvent =
  | { event: "ready"; protocol: string }
  | {
      event: "stopped";
      reason: string;
      description?: string;
      file: string;
      line: number;
      frames: PyFrame[];
      watches: WatchValue[];
    }
  | { event: "variables"; ref: number; variables: VariableInfo[] }
  | { event: "evaluated"; expr: string; value?: string; type?: string; error?: string; variables_reference?: number }
  | { event: "exited"; code: number }
  | { event: "breakpoints" | "watches" | "error" | "postmortem"; [k: string]: unknown };

/** Breakpoint conditions and watched expressions: what the learner asked, kept across sessions of one app run. */
interface Extras {
  conditions: Record<string, string>; // "file:line" -> condition
  watches: string[];
  watchValues: WatchValue[];
  setCondition: (file: string, line: number, condition: string) => void;
  setWatches: (watches: string[]) => void;
  setWatchValues: (values: WatchValue[]) => void;
}

export const usePythonDebugExtras = create<Extras>((set) => ({
  conditions: {},
  watches: [],
  watchValues: [],
  setCondition: (file, line, condition) =>
    set((s) => {
      const conditions = { ...s.conditions };
      if (condition.trim()) conditions[`${file}:${line}`] = condition.trim();
      else delete conditions[`${file}:${line}`];
      return { conditions };
    }),
  setWatches: (watches) => set({ watches }),
  setWatchValues: (watchValues) => set({ watchValues }),
}));

/** Breakpoints as jmdebug takes them: per file, each line with its condition, if it has one. */
export function breakpointsFor(breakpoints: Record<string, number[]>, conditions: Record<string, string>) {
  const out: Record<string, { line: number; condition?: string }[]> = {};
  for (const [file, lines] of Object.entries(breakpoints)) {
    out[file] = lines.map((line) =>
      conditions[`${file}:${line}`] ? { line, condition: conditions[`${file}:${line}`] } : { line },
    );
  }
  return out;
}

/** Parse a stderr line: the event it carries, or null for the program's own output. */
export function parseEvent(line: string): PyEvent | null {
  if (!line.startsWith(MARK)) return null;
  try {
    return JSON.parse(line.slice(MARK.length)) as PyEvent;
  } catch {
    return null;
  }
}

type Listener = (event: PyEvent) => void;

/** One debug session at a time: the run it lives in, its frames, and the replies its requests are waiting for. */
class PythonDebugSession {
  runId: string | null = null;
  frames: PyFrame[] = [];
  /** Stopped at a line, reading commands; while it runs, commands wait for its next pause. */
  paused = false;
  private listeners = new Set<Listener>();
  private waitingVariables = new Map<number, ((v: VariableInfo[]) => void)[]>();
  private waitingEvaluate: { expr: string; resolve: (e: WatchValue) => void }[] = [];

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** An event from the terminal's stderr, for the run `runId`. */
  receive(event: PyEvent, runId: string): void {
    if (event.event === "ready") this.runId = runId;
    if (event.event === "stopped") {
      this.frames = event.frames;
      this.paused = true;
    }
    if (event.event === "variables") {
      const waiting = this.waitingVariables.get(event.ref);
      const resolve = waiting?.shift();
      if (resolve) resolve(event.variables);
    }
    if (event.event === "evaluated") this.waitingEvaluate.shift()?.resolve(event);
    if (event.event === "exited") {
      this.runId = null;
      this.frames = [];
      this.paused = false;
      this.settleWaiting();
    }
    for (const listener of this.listeners) listener(event);
  }

  /** The run ended: if its session never said `exited`, it ends now, so the panel never waits on a gone process. */
  runEnded(runId: string, code: number): void {
    if (this.runId === runId) this.receive({ event: "exited", code }, runId);
  }

  async send(command: Record<string, unknown>): Promise<void> {
    if (!this.runId) return;
    if (["continue", "step", "next", "out"].includes(command.cmd as string)) this.paused = false;
    await invoke("interactive_input", { line: MARK + JSON.stringify(command), runId: this.runId });
  }

  /** End the program: from its pause, through the debugger (exit 130); while it runs, as Ctrl+C would. */
  async stopRun(): Promise<void> {
    if (!this.runId) return;
    if (this.paused) await this.send({ cmd: "stop" });
    else await invoke("interactive_stop", { runId: this.runId });
  }

  /** The program is gone: every question still waiting for it is answered now, so nothing awaits forever. */
  private settleWaiting(): void {
    for (const waiting of this.waitingVariables.values()) waiting.forEach((resolve) => resolve([]));
    this.waitingVariables.clear();
    this.waitingEvaluate.splice(0).forEach(({ expr, resolve }) => resolve({ expr, error: "the program has ended" }));
  }

  variables(ref: number): Promise<VariableInfo[]> {
    if (!this.runId) return Promise.resolve([]);
    return new Promise((resolve) => {
      const waiting = this.waitingVariables.get(ref) ?? [];
      waiting.push(resolve);
      this.waitingVariables.set(ref, waiting);
      void this.send({ cmd: "variables", ref });
    });
  }

  evaluate(expr: string, frame: number): Promise<WatchValue> {
    if (!this.runId) return Promise.resolve({ expr, error: "the program has ended" });
    return new Promise((resolve) => {
      this.waitingEvaluate.push({ expr, resolve });
      void this.send({ cmd: "evaluate", expr, frame });
    });
  }
}

export const pythonDebug = new PythonDebugSession();
