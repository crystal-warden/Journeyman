import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import type { ToolchainManifest } from "../../flows/toolchain";

/**
 * The code map: what the learner's own code declares and what depends on what, from the pack's `codemap` command
 * (the pack's contextcloud index, run by the pack's Python in the sandbox). It answers people first: where a name is defined,
 * who calls it, what it calls, who imports it. Every link says how sure it is, and an unknown is shown as unknown
 * with its reason, never as a guess.
 */

/** How a link was established: resolved with certainty, inferred, or not resolvable statically. */
export type Certainty = "semantic" | "heuristic" | "unknown";

export interface Site {
  file: string;
  line: number;
  /** The function or class the site is in (a caller), or the target it names (a callee). */
  name?: string;
  certainty?: Certainty;
  /** Why a link is not certain: a decorator in between, several candidates, a name looked up at run time. */
  note?: string;
  /** A certain call a second checker (Pyrefly) says reaches another function: both answers and where to look. The
   *  certainty stays `semantic`; the map's answer is still its own. */
  contested?: Contest;
}

/** What one checker answered at a contested call. */
export interface EngineAnswer {
  engine: string;
  /** The checker's name as people read it (Pyrefly). */
  label: string;
  version?: string | null;
  /** One function named, several, or none it could tell. */
  status: "definite" | "candidates" | "none";
  /** True when it names what the map names. */
  agrees: boolean;
  target?: string;
  file?: string | null;
  line?: number | null;
  targets?: { target: string; file?: string | null; line?: number | null; outside?: boolean }[];
}

/** A contested call (contextcloud's edge_evidence): the map is certain of one function, and another checker names a
 *  different one in the learner's own code. */
export interface Contest {
  word: "contested";
  /** The function the map is sure the call reaches. */
  contextCloud: string;
  /** The checks the call passed, which are why the map is sure. */
  why: string[];
  engines: EngineAnswer[];
  /** The call to look at, `file:line`. */
  trace: string;
  note: string;
}

export interface SymbolMatch {
  symbol: string;
  kind: string;
  file: string;
  line: number;
}

export interface WhereAnswer {
  query: string;
  /** The symbol answered for, or null when the query matched none or several (see `matches`). */
  symbol: string | null;
  matches: SymbolMatch[];
  defined: Site[];
  calledFrom: Site[];
  /** The lesson's tests (the pack's gates) that call it, apart from the learner's own callers. */
  testedBy?: Site[];
  calls: Site[];
  importedBy: Site[];
  readAt: Site[];
  /** Python's own functions it calls (ValueError, str.join), listed apart from the learner's code. */
  callsPython?: string[];
  /** Contested calls a second checker says reach this name, though the map is sure they reach another. */
  contestedFrom?: Site[];
}

/** The words people read for each certainty. */
export const CERTAINTY_LABEL: Record<Certainty, string> = {
  semantic: "certain",
  heuristic: "likely",
  unknown: "can't tell",
};

/** True when the pack ships a code map for its language. */
export function hasCodeMap(toolchain: ToolchainManifest | null | undefined): boolean {
  return !!toolchain?.commands?.some((c) => c.name === "codemap");
}

interface ToolOutput {
  stdout: string;
  stderr: string;
  success: boolean;
}

let inFlight = 0;
// Every code map command, one at a time, in the order asked: each one brings the same index up to date before it
// answers (journeyman.py: index, where, search, diagnose, after-run, record, since-green and timeline all index first),
// and two at once each read and write the whole index, so the second paid for the first again (an index and an
// after-run overlapped on a 4-core machine, 2026-10-31).
let tail: Promise<unknown> = Promise.resolve();

/** How many code map commands are queued or running now: the background index waits for them, since each one
 *  brings the index up to date itself (backgroundIndex.ts). */
export function codemapInFlight(): number {
  return inFlight;
}

/**
 * How current the code map is with the learner's saves, counted in saves: `saved` saves so far, the latest command to
 * start began after `started` of them (so its answer will cover them), and the latest to finish covered `covered`.
 * An answer may be older than the last save while `covered < saved`; the Code map tab says so (CodeMapPanel.tsx).
 */
export interface CodeMapFreshness {
  saved: number;
  started: number;
  covered: number;
}

export const useCodeMapFreshness = create<CodeMapFreshness>(() => ({ saved: 0, started: 0, covered: 0 }));

/** A Python file was saved: the map is behind it until a command that starts after now finishes. */
export function noteCodeMapSave(): void {
  useCodeMapFreshness.setState((s) => ({ saved: s.saved + 1 }));
}

/** True while a save is not yet covered by a code map command that has started (one is pending, or none is asked). */
export function saveUncovered(): boolean {
  const s = useCodeMapFreshness.getState();
  return s.started < s.saved;
}

/** Run the pack's `codemap` command, after any other code map command has finished, counted from the moment it is
 *  asked for. `before` runs in its turn, just before the command (after-run writes the run's output first). */
export function runCodemap(
  toolchain: ToolchainManifest,
  args: string[],
  before?: () => Promise<unknown>,
): Promise<ToolOutput> {
  inFlight += 1;
  const turn = tail.then(async () => {
    if (before) await before();
    const seq = useCodeMapFreshness.getState().saved;
    useCodeMapFreshness.setState((s) => ({ started: Math.max(s.started, seq) }));
    try {
      return await invoke<ToolOutput>("run_toolchain", {
        toolchain,
        command: "codemap",
        args,
        learnerEnv: null,
        workingDir: null,
      });
    } finally {
      // A failed run counts as caught up too: what it could read it read, and the next save asks again.
      useCodeMapFreshness.setState((s) => ({ covered: Math.max(s.covered, seq) }));
    }
  });
  tail = turn.catch(() => undefined);
  return turn.finally(() => {
    inFlight -= 1;
  });
}

async function codemap(toolchain: ToolchainManifest, args: string[]): Promise<unknown> {
  const out = await runCodemap(toolchain, args);
  if (!out.success) throw new Error(out.stderr.trim().split("\n").pop() || "the code map did not answer");
  return JSON.parse(out.stdout);
}

/** Bring the index up to date with the workspace: only files that changed are read again. */
export async function indexWorkspace(toolchain: ToolchainManifest): Promise<{ files: number; changed: number }> {
  return (await codemap(toolchain, ["--json", "index"])) as { files: number; changed: number };
}

/** Everything the index knows about a name: a dotted name (`qdesk.rules.disposition`) or a bare one (`disposition`).
 *  The command brings the index up to date first, so the answer is about the files as they are now. */
export async function where(toolchain: ToolchainManifest, name: string): Promise<WhereAnswer> {
  return (await codemap(toolchain, ["--json", "where", name])) as WhereAnswer;
}

/** One change the edit log recorded, in plain words ("defects.py on disk: renamed defect_rate to rate_of"). */
export interface TimelineEvent {
  event: number;
  kind: string;
  file: string;
  /** Seconds since the epoch. */
  at: number;
  /** False for a first reading of a file and a re-read that changed nothing of the learner's. */
  change: boolean;
  words: string;
  tier?: string | null;
  /** The calls whose certainty moved at this event, though the calls themselves stayed. */
  certainty_changed?: CertaintyChange[];
}

/** One call whose certainty moved while the call stayed: certain to can't tell after a patch elsewhere, back again,
 *  or a certain call a second checker now contests (or no longer does). From the code map's edit log. */
export interface CertaintyChange {
  kind: string;
  /** The function the call is in. */
  subject: string | null;
  /** The call as written. */
  name: string | null;
  /** The function the map reads it as reaching. */
  target: string | null;
  from: Certainty;
  to: Certainty;
  reason: string | null;
  direction: "less_certain" | "more_certain" | "reason_only" | "contested" | "uncontested";
  /** The file the call is in. */
  file: string;
  tier?: string | null;
  event: number;
  cause?: number | null;
  /** The edit log's own sentence for it. */
  words: string;
}

/** A coding session as the edit log saw it: what changed, in order, and what is still only in the editor. */
export interface TimelineSession {
  session: number;
  started: number;
  ended: number;
  events: TimelineEvent[];
  /** Each symbol changed, with the event of its first change, in that order. */
  changed: [string, number][];
  renamed: [string, string, number][];
  /** Written in the editor and not saved since. */
  created_unsaved: string[];
  most_churn: string | null;
  /** Every certainty change of the session, in order. */
  certainty_changed?: CertaintyChange[];
  /** The session's certainty changes in one sentence, or null when there were none. */
  certainty_words?: string | null;
}

/** The latest session's changes, from the code map's edit log. Indexing first records edits made since. */
export async function timeline(toolchain: ToolchainManifest): Promise<{ sessions: TimelineSession[] }> {
  return (await codemap(toolchain, ["--json", "timeline"])) as { sessions: TimelineSession[] };
}
