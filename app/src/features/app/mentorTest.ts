import type { DeviceInfo } from "../../hooks/useCapabilities";
import type { AiProvenance } from "../mentor/aiMarking";

/**
 * Options > Test This Computer for the Mentor: the shapes the commands answer with (src-tauri/src/mentor_test.rs,
 * mentor/trial.rs) and the words the dialog says about them. The thresholds and the bounds come from Rust, so the
 * window states exactly what the test does.
 */

export interface TestModel {
  file: string;
  params_b: number;
  approx_bytes: number;
  downloaded: boolean;
  /** The estimate recommends it on this computer. */
  recommended: boolean;
  /** It fits in this computer's memory at all; a model that does not is not tested. */
  fits_in_memory: boolean;
}

export interface MentorOverride {
  model_file: string;
  tokens_per_second: number;
  chosen_at: number;
}

export interface SpeedThresholds {
  usable: number;
  comfortable: number;
}

export interface TestEstimate {
  device: DeviceInfo;
  estimated_tier: string;
  reason: string;
  estimated_model: string | null;
  mentor_model: string | null;
  models: TestModel[];
  override: MentorOverride | null;
  thresholds: SpeedThresholds;
  limits: { seconds: number; max_tokens: number; context_tokens: number; threads: number };
  prompt: string;
  running: boolean;
}

export type Verdict = "too_slow" | "usable" | "comfortable";
export type Phase = "pausing" | "loading" | "answering";

export type Outcome =
  | {
      kind: "finished";
      load_ms: number;
      first_token_ms: number;
      tokens: number;
      tokens_per_second: number;
      verdict: Verdict;
      answer: string;
      capped: boolean;
    }
  | { kind: "cancelled" }
  | { kind: "timed_out"; phase: "loading" | "answering"; tokens: number }
  | { kind: "failed"; message: string };

export type RunState =
  | { status: "idle" }
  | { status: "starting" }
  | { status: "running"; phase: Phase; elapsedMs: number; tokens: number }
  | {
      status: "done";
      modelFile: string;
      outcome: Outcome;
      mentorResumed: boolean;
      /** A finished answer's marking: the signed record (mentor_test.rs), or the unsigned marking when signing failed. */
      provenance?: AiProvenance;
    };

/** The warning shown whenever the estimate does not recommend the chosen model here. */
export const NOT_RECOMMENDED_WARNING =
  "Try this at your own risk. Based on our conservative estimates we don't recommend it on this computer: it may run slowly, and the computer may get hot or slow down while it runs.";

export function tierName(tier: string): string {
  if (tier === "full") return "the full mentor (full tier)";
  if (tier === "mid") return "the basic mentor (mid tier)";
  return "no local mentor (floor tier)";
}

/** What the estimate means for the person, in plain words. */
export function tierMeaning(tier: string): string {
  if (tier === "full") {
    return "Journeyman expects this computer to run the full mentor, Gemma 4 31B, at a speed that is comfortable to read.";
  }
  if (tier === "mid") {
    return "Journeyman expects this computer to run the basic mentor, Qwen3-4B, on its own, and keeps the larger model for computers with a graphics card of 24 GB or more.";
  }
  return "Journeyman runs no mentor model on this computer, so that the memory and cores stay with your own programs. The estimate is cautious on purpose, so a model may still run here, only more slowly than we would like.";
}

const RAM_SOURCES: Record<string, string> = {
  host: "as the system reports it",
  "cgroup-limit": "the limit set for this app",
  forced: "set for testing",
};

const VRAM_SOURCES: Record<string, string> = {
  "nvidia-smi": "read from the NVIDIA driver",
  "amdgpu-sysfs": "read from the AMD driver",
  "xe-sysfs": "read from the Intel driver",
  "windows-registry": "read from Windows",
  unified: "a share of the memory the processor and the graphics share",
  forced: "set for testing",
  none: "no graphics card with its own memory was found",
};

/** The measured device in one sentence. */
export function deviceSentence(d: DeviceInfo): string {
  const ram = `${d.ram_gb} GB of memory (${RAM_SOURCES[d.ram_source] ?? d.ram_source})`;
  const cores = `${d.cpu_cores} physical cores and ${d.cpu_threads ?? d.cpu_cores} threads`;
  const source = d.vram_source ?? "none";
  const vram = `${d.vram_gb} GB of graphics memory (${VRAM_SOURCES[source] ?? source})`;
  return `This computer has ${ram}, ${cores}, and ${vram}.`;
}

export function gigabytes(bytes: number): string {
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** The model the dialog selects first: the one the estimate gives, else the smallest that fits. */
export function firstChoice(est: TestEstimate): string | null {
  const fitting = est.models.filter((m) => m.fits_in_memory);
  return est.estimated_model ?? fitting[fitting.length - 1]?.file ?? null;
}

/** The phase alone, for the live region: it changes three or four times a test, so each change is worth hearing. */
export function phaseText(run: RunState): string {
  if (run.status === "starting") return "Starting the test…";
  if (run.status !== "running") return "";
  if (run.phase === "pausing") return "Pausing the mentor so the test has the memory to itself…";
  if (run.phase === "loading") return "Loading the model…";
  return "The model is answering…";
}

/** The progress line, said as it is: what the test is doing and for how long. */
export function progressText(run: RunState): string {
  if (run.status === "starting") return "Starting the test…";
  if (run.status !== "running") return "";
  if (run.phase === "pausing") return "Pausing the mentor so the test has the memory to itself…";
  if (run.phase === "loading") return `Loading the model… ${seconds(run.elapsedMs)} so far.`;
  const tokens = run.tokens === 1 ? "1 token" : `${run.tokens} tokens`;
  return `Answering… ${tokens} so far, ${seconds(run.elapsedMs)} since the start.`;
}

export function verdictText(verdict: Verdict, tokensPerSecond: number, t: SpeedThresholds): string {
  const speed = `${tokensPerSecond} tokens a second`;
  if (verdict === "too_slow") {
    return `Too slow to use as a mentor: ${speed}, under the ${t.usable} a mentor needs. An answer would take minutes.`;
  }
  if (verdict === "usable") {
    return `Usable but slow: ${speed}, between ${t.usable} and ${t.comfortable}. Answers come, and you wait for them.`;
  }
  return `Comfortable: ${speed}, above ${t.comfortable}. Answers arrive about as fast as you read.`;
}

/** The one sentence the status region says when a test ends. */
export function outcomeText(outcome: Outcome, t: SpeedThresholds, limitSeconds: number): string {
  switch (outcome.kind) {
    case "finished":
      return `The test is done. ${verdictText(outcome.verdict, outcome.tokens_per_second, t)}`;
    case "cancelled":
      return "The test was cancelled and the model was stopped, so its memory is free again.";
    case "timed_out":
      return outcome.phase === "loading"
        ? `The model did not finish loading within ${limitSeconds} seconds, so the test stopped it. That is too slow to use as a mentor on this computer.`
        : `The answer did not finish within ${limitSeconds} seconds (${outcome.tokens} tokens), so the test stopped the model. That is too slow to use as a mentor on this computer.`;
    case "failed":
      return `The test could not finish: ${outcome.message}`;
  }
}

export function msText(ms: number): string {
  return seconds(ms);
}
