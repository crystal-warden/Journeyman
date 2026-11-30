/**
 * The learner's own last working version (src-tauri/src/workspace/rollback.rs), from the app's side.
 *
 * The rule (2026-10-25): a stuck learner may roll their programs back to the working version they wrote
 * themselves, never take the pack's. So the app keeps the learner's files as they were when a FULL test run passed
 * (every test the workspace holds, the lesson's gates restored as delivered), per lesson, and the "Stuck?" panel
 * offers the most recent one back. A lesson completing is not the trigger: a lesson may finish on its question set
 * or on one named test while other code is broken, and only a whole passing run says the program worked as written.
 * A rollback restores the learner's own work, so it is not a practice-record event and moves no lesson step.
 */
import type { ToolchainManifest } from "../flows/toolchain";
import { toolchainOutcomeEvents } from "../flows/observedEvents";
import type { PortfolioIndex } from "./portfolio";

export interface WorkingVersion {
  /** The lesson whose files the workspace held when the run passed. */
  lesson: string;
  /** Unix seconds when the passing run started. */
  taken: number;
  files: string[];
}

export interface RollbackReport {
  restored: string[];
  archived: string[];
  moved: string[];
  unchanged: string[];
}

/** Arguments that narrow a run to some tests: a name, a pattern (`-k`), a package (`-p`, cargo). */
const NARROWING = /^(-k|--k|-p|--package)/;

/**
 * A run of the toolchain's `test` command over everything, from the workspace's top: no test named, no pattern,
 * no package. `python -m unittest -v` is full; `python -m unittest tests.test_capa`, or any run from a subfolder
 * (which discovers only that folder), is not.
 */
export function isFullTestRun(command: string, args: readonly string[], cwd: string | undefined): boolean {
  if (command !== "test" || (cwd ?? "") !== "") return false;
  return args.every((a) => a.startsWith("-") && !NARROWING.test(a));
}

/** The run passed as a whole: it exited 0 and reached the command's declared result, if it declares one. */
export function testRunPassed(
  spec: ToolchainManifest | null,
  success: boolean,
  ctx: { args?: readonly string[]; stdout?: string; stderr?: string },
): boolean {
  if (!spec || !success) return false;
  const passed = spec.commands?.find((c) => c.name === "test")?.events?.passed;
  if (!passed) return success;
  return toolchainOutcomeEvents(spec, "test", success, ctx).includes(passed);
}

/**
 * The pack's own files, never part of a working version and never touched by a rollback: every lesson's gate files
 * and the tests lessons retire.
 */
export function packOwnedPaths(index: PortfolioIndex | null): string[] {
  if (!index) return [];
  const paths = new Set<string>();
  for (const entries of Object.values(index.lessons)) for (const e of entries) if (e.mode === "gate") paths.add(e.path);
  for (const retired of Object.values(index.retired)) for (const p of retired) paths.add(p);
  return [...paths].sort();
}

/** The archive folder a rollback at `stamp` copies the learner's current files into. */
export function rollbackLabel(stamp: string): string {
  return `rollback-${stamp}`;
}

/** One terminal line per thing a rollback changed. */
export function describeRollback(r: RollbackReport): string[] {
  return [
    ...r.archived.map((p) => `kept your previous version at ${p}`),
    ...r.moved.map((p) => `moved ${p.split("/").slice(2).join("/")} (added since then) to ${p}`),
    ...r.restored.map((p) => `restored ${p} from your last working version`),
  ];
}
