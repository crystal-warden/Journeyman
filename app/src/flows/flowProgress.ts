/**
 * Per-flow lesson position, persisted so a relaunch resumes where the learner stopped.
 *
 * One record document (records/store.ts) holds a map of flowId → position, mirroring the ledger's storage posture:
 * storage failures are swallowed (the lesson still works, it just forgets), and corrupt or
 * unrecognizable state resets to the flow's start — fail to floor, never to a crash.
 *
 * `docHash` is the sha256 of the flow document the position was saved against. A position in a
 * lesson that has since been re-authored may name a step that no longer exists or sit past an
 * edit that changed what the steps mean, so a hash mismatch invalidates the save rather than
 * trusting it. Losing a lesson position to a curriculum update is a shrug; resuming into the
 * wrong step of a changed lesson is a lie about where the learner is.
 */

import { DebouncedPersistence } from "../utils/debouncedPersistence";

export const FLOW_PROGRESS_KEY = "journeyman.flowProgress.v1";

/**
 * The identity a lesson position is saved against. A lesson that declares `activity:` in its front matter is keyed
 * to that declaration, so a pack update that only rewords the text keeps the learner's place and a finished lesson
 * stays finished; the pack changes the declaration when the activity itself changes (what to build, which tests
 * gate it), and the lesson reopens. A lesson without one is keyed to its whole text, as before.
 */
export function progressIdentity(flowText: string, textHash: string): string {
  const activity = flowActivity(flowText);
  return activity === null ? textHash : `activity:${activity}`;
}

/** The `activity:` value of a flow's front matter, or null when it has none. */
export function flowActivity(flowText: string): string | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(flowText);
  if (!m) return null;
  const line = m[1].split(/\r?\n/).find((l) => /^activity\s*:/.test(l));
  const value = line?.slice(line.indexOf(":") + 1).trim();
  return value ? value : null;
}

export interface FlowPosition {
  current: string;
  visited: string[];
  docHash: string;
}

function deserializeFlowProgress(raw: string): Record<string, FlowPosition> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, FlowPosition>;
    }
  } catch {
    // Fail to floor
  }
  return {};
}

const persistence = new DebouncedPersistence<Record<string, FlowPosition>>({
  record: "flow_progress",
  debounceMs: 2000,
  initialValue: {},
  deserialize: deserializeFlowProgress,
});

/** The whole flowId → position map. Exported for the progress bundle (export/import). */
export function readFlowProgress(): Record<string, FlowPosition> {
  return persistence.get();
}

/** Replace the whole flowId → position map — used when merging an imported bundle. */
export function writeFlowProgress(all: Record<string, FlowPosition>): void {
  persistence.set(all);
}

/**
 * Merge two progress maps, keeping the FURTHEST position per flow. Same `docHash` ⇒ union the visited
 * steps and keep whichever `current` has seen more; different `docHash` (a re-authored lesson) ⇒ keep
 * the entry with more visited steps (a stale one is invalidated at load by its hash anyway).
 */
function isFlowPosition(entry: unknown): entry is FlowPosition {
  const e = entry as Partial<FlowPosition> | null;
  return (
    !!e &&
    typeof e === "object" &&
    typeof e.current === "string" &&
    typeof e.docHash === "string" &&
    Array.isArray(e.visited) &&
    e.visited.every((v) => typeof v === "string")
  );
}

export function mergeFlowProgress(
  a: Record<string, FlowPosition>,
  b: Record<string, FlowPosition>,
): Record<string, FlowPosition> {
  const out: Record<string, FlowPosition> = { ...a };
  for (const [flowId, inc] of Object.entries(b)) {
    // An imported bundle is outside data: an entry of the wrong shape is skipped, not merged, so a bad bundle cannot
    // throw half way through an import that has already merged the ledger (fixed 2026-10-27).
    if (!isFlowPosition(inc)) continue;
    const cur = out[flowId];
    if (!cur) {
      out[flowId] = inc;
    } else if (cur.docHash === inc.docHash) {
      const visited = [...new Set([...cur.visited, ...inc.visited])];
      out[flowId] = {
        docHash: cur.docHash,
        visited,
        current: inc.visited.length > cur.visited.length ? inc.current : cur.current,
      };
    } else if (inc.visited.length > cur.visited.length) {
      out[flowId] = inc;
    }
  }
  return out;
}

/** The saved position for a flow, or null when there is none, it is malformed, or it is stale. */
export function loadFlowPosition(flowId: string, docHash: string): FlowPosition | null {
  const entry = persistence.get()[flowId];
  if (
    !entry ||
    typeof entry.current !== "string" ||
    !Array.isArray(entry.visited) ||
    entry.visited.some((v) => typeof v !== "string")
  ) {
    return null;
  }
  if (entry.docHash !== docHash) return null;
  return { current: entry.current, visited: entry.visited, docHash };
}

export function saveFlowPosition(flowId: string, position: FlowPosition): void {
  persistence.update((all) => ({
    ...all,
    [flowId]: position,
  }));
}

export function clearFlowPosition(flowId: string): void {
  persistence.update((all) => {
    if (flowId in all) {
      const next = { ...all };
      delete next[flowId];
      return next;
    }
    return all;
  });
}

/** Forget every lesson position of one pack (`packId:` keys), when the pack is removed with its work. Written at once. */
export function clearPackFlowPositions(packId: string): void {
  const prefix = `${packId}:`;
  persistence.update((all) => {
    if (!Object.keys(all).some((k) => k.startsWith(prefix))) return all;
    return Object.fromEntries(Object.entries(all).filter(([k]) => !k.startsWith(prefix)));
  });
  persistence.flush();
}

/** Synchronously flush flow progress writes. */
export function flushFlowProgress(): void {
  persistence.flush();
}

/** Clear all flow progress. */
export function clearAllFlowProgress(): void {
  persistence.clear();
}
