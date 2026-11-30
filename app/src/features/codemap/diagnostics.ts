import { create } from "zustand";
import { invoke } from "@tauri-apps/api/core";
import type { ToolchainManifest } from "../../flows/toolchain";
import { runCodemap } from "./codemap";

/**
 * A failed run, explained from the code map (contextcloud's diagnose.py): the output is kept beside the index and
 * `codemap diagnose` reads it against the learner's code. Each finding is confirmed (a fact), a candidate (worth
 * checking, never asserted) or unknown (said so). The words below leave the correction to the learner: "compare
 * the two names", never "change untis to units".
 */

export type Outcome = "confirmed" | "candidate" | "unknown";

export interface Finding {
  outcome: Outcome;
  claim: string;
  subject?: string;
  name?: string;
  site?: string;
  module?: string;
  params?: string[];
  function?: string;
  reason?: string;
  /** since-green: the run a test last passed in, how a function changed, and how surely the test reaches it. */
  run?: number;
  time?: string;
  how?: "added" | "removed" | "edited";
  reach?: "certain" | "likely" | "unresolved";
  note?: string;
}

/** For one failing test: what changed since it last passed, and which of those changes lie on its path. */
export interface SinceGreen {
  test: string;
  findings: Finding[];
}

/** A frame of the traceback: one step of the path this exception took, in this run (not a full execution trace:
 *  what ran and returned before it is not in it). `file` is null for a frame outside the workspace. */
export interface Frame {
  file: string | null;
  line: number;
  function: string;
}

const LAST_RUN = ".journeyman/diagnostics/last-run.txt";

// The shapes contextcloud's `has_failure` reads (diagnose.py), kept in step with it: a traceback, an exception group's
// report, and a SyntaxError that stopped the program before it ran, which Python prints as a `File "x", line N` frame
// and the error with no Traceback header.
const SYNTAX_FRAME = /^ {2}File "[^"]+", line \d+$/m;
const SYNTAX_ERROR = /^(?:[A-Za-z_][\w]*\.)*(?:SyntaxError|IndentationError|TabError)(?::|$)/m;
const GROUP_HEAD = /^\s*\+ (?:Base )?Exception Group Traceback/m;

/** True when a run's output holds a failure the map can read: a traceback, an exception group, or a SyntaxError. */
export function hasTraceback(output: string): boolean {
  const text = output.replace(/\r\n/g, "\n");
  return (
    text.includes("Traceback (most recent call last):") ||
    GROUP_HEAD.test(text) ||
    (SYNTAX_FRAME.test(text) && SYNTAX_ERROR.test(text))
  );
}

/** True when a run's output is worth the map's follow-up: a traceback, or a test run's per-test results (a green
 *  run is recorded too: it is what a later failure is compared against). */
export function worthFollowingUp(output: string): boolean {
  return hasTraceback(output) || /\.\.\. (ok|FAIL|ERROR)\s*$/m.test(output);
}

export interface AfterRun {
  findings: Finding[];
  frames: Frame[];
  sinceGreen: SinceGreen[];
}

/** A run's follow-up from the map, in one process: a test run recorded, a traceback explained, and for each failing
 *  test (up to three) what changed since it last passed. */
export async function afterRun(toolchain: ToolchainManifest, output: string): Promise<AfterRun> {
  // Queued at once, so a background index due now waits for it and is then covered by it, not run back to back.
  const out = await runCodemap(toolchain, ["--json", "after-run", LAST_RUN], () =>
    invoke("save_last_run", { content: output }),
  );
  if (!out.success) throw new Error(out.stderr.trim().split("\n").pop() || "the code map could not read the run");
  const answer = JSON.parse(out.stdout) as AfterRun;
  return { findings: answer.findings, frames: answer.frames, sinceGreen: answer.sinceGreen };
}

/** A finding as a sentence, with the site to link (when it has one). */
export function sentence(f: Finding): { text: string; site?: string } {
  const s = f.subject ? `\`${f.subject}\`` : "";
  const n = f.name ? `\`${f.name}\`` : "";
  switch (f.claim) {
    case "raised_at":
      return {
        text: `Python stopped here${f.function && f.function !== "<module>" ? `, in \`${f.function}\`` : ""}.`,
        site: f.site,
      };
    case "not_defined":
      return { text: `Nothing named ${s} is defined in \`${f.module}\`.` };
    case "not_imported":
      return { text: `\`${f.module}\` does not import ${s}.` };
    case "defined_at":
      return { text: `${s} is defined here.`, site: f.site };
    case "module_lacks":
      return { text: `\`${f.module}\` defines no ${s}.` };
    case "module_absent":
      return { text: `There is no module ${s} in your workspace.` };
    case "module_at":
      return {
        text: `${s} is a module in your workspace; a package's modules are there only once something imports them.`,
        site: f.site,
      };
    case "import_cycle":
      return { text: `\`${(f.subject ?? "").split(",").join("` and `")}\` import each other.` };
    case "signature":
      return { text: `${s} is defined here, with the parameters (${(f.params ?? []).join(", ")}).`, site: f.site };
    case "similar_name":
      return { text: `${n} is spelled like ${s}. Compare the two names.`, site: f.site };
    case "import_from":
      return { text: `${s} lives in \`${f.module}\`. Is that where it is imported from?` };
    case "reexport":
      return { text: `Or \`${f.module}\` was meant to make ${s} available itself.` };
    case "circular_import":
      return {
        text: "Two modules that import each other can leave one half loaded when the other asks for a name in it.",
      };
    case "similar_module":
      return { text: `Your workspace has a module ${n}, spelled like ${s}.` };
    case "similar_attribute":
      return { text: `The object has ${n}, spelled like ${s}. Compare the two.`, site: f.site };
    case "import_module":
      return { text: `${s} is used without being imported.` };
    case "last_green":
      return { text: `It last passed in run ${f.run}${f.time ? `, at ${f.time.slice(11, 16)}` : ""}.` };
    case "changed":
      return { text: `${s} has been ${f.how ?? "edited"} since then.` };
    case "on_path":
      return {
        text:
          f.reach === "certain"
            ? `${s} changed, and this test reaches it.`
            : f.reach === "likely"
              ? `${s} changed, and this test probably reaches it (through a link the map inferred).`
              : `${s} changed, and this test may reach it, through a call the map could not resolve.`,
      };
    case "no_green":
      return { text: "This test has not passed in any run on record, so there is no earlier version to compare with." };
    case "no_record":
      return { text: "This test has no run on record yet." };
    case "stale":
      return { text: `${s} changed after this run, so the map says nothing about its names.` };
    case "cause":
      return {
        text: f.reason
          ? `${f.reason.charAt(0).toUpperCase()}${f.reason.slice(1)}.`
          : "The map cannot tell why from the code alone.",
      };
    default:
      return { text: f.claim };
  }
}

interface MapFindingsState {
  chapterId: string | null;
  findings: Finding[];
  frames: Frame[];
  sinceGreen: SinceGreen[];
  set: (chapterId: string | null, answer: AfterRun) => void;
  clear: () => void;
}

export const useMapFindings = create<MapFindingsState>((set) => ({
  chapterId: null,
  findings: [],
  frames: [],
  sinceGreen: [],
  set: (chapterId, answer) => set({ chapterId, ...answer }),
  clear: () => set({ chapterId: null, findings: [], frames: [], sinceGreen: [] }),
}));

/** The dotted name the code map knows a frame's function by: `qdesk/report.py` in `tally` is `qdesk.report.tally`.
 *  A method's frame names only the method, so the map is asked by its bare name and offers the matches. */
export function frameSymbol(frame: Frame): string | null {
  if (!frame.file || frame.function === "<module>" || frame.function.startsWith("<")) return null;
  const module = frame.file
    .replace(/\.py$/, "")
    .replace(/\/__init__$/, "")
    .split("/")
    .join(".");
  return frame.function.includes(".") ? (frame.function.split(".").pop() ?? null) : `${module}.${frame.function}`;
}

/** A question for the Code map tab from elsewhere in the app (the error's path), with a count so the same question
 *  asked again is asked again. */
export const useCodeMapQuestion = create<{ name: string; asked: number; ask: (name: string) => void }>((set) => ({
  name: "",
  asked: 0,
  ask: (name) => set((s) => ({ name, asked: s.asked + 1 })),
}));
