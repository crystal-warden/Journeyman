import type { DebugStoppedPayload } from "../../store/uiStore";

/** What the status line says, and what a screen reader hears when it changes: where the program is paused, and why. */
export function debugStatusText(stopped: DebugStoppedPayload | null): string {
  if (!stopped) return "Running…";
  const where = stopped.file ? ` at ${stopped.file.split("/").pop()} line ${stopped.line ?? 0}` : "";
  const why =
    stopped.reason === "exception"
      ? "an uncaught exception"
      : stopped.reason === "breakpoint"
        ? "a breakpoint"
        : "a step";
  return `Paused${where}, on ${why}${stopped.description ? `: ${stopped.description}` : ""}.`;
}

/** The values one pause showed, for one frame: what the next pause is compared with. */
export interface VariableSnapshot {
  /** The frame the values are from (its file and function), so a different frame is never compared. */
  frame: string;
  values: Record<string, string>;
}

/**
 * The variables whose value changed between two pauses in the same frame, including one that is new since. Nothing
 * at the first pause, or when the frame is a different one (a call stepped into, a frame selected in the stack).
 */
export function changedVariables(before: VariableSnapshot | null, now: VariableSnapshot | null): Set<string> {
  const changed = new Set<string>();
  if (!before || !now || before.frame !== now.frame) return changed;
  for (const [name, value] of Object.entries(now.values)) if (before.values[name] !== value) changed.add(name);
  return changed;
}

/** What the status line adds after a step that changed values: "Changed: total, n." */
export function changedText(changed: ReadonlySet<string>): string {
  return changed.size === 0 ? "" : ` Changed: ${[...changed].join(", ")}.`;
}

/**
 * The QA id of a breakpoint's condition box. Each box is its own control, so the id carries the file and line; the first
 * box in the list also keeps the bare id the QA walker has always typed into, since it removes other files' breakpoints
 * until the one it wants is first.
 */
export function breakpointConditionQaId(file: string, line: number, index: number): string {
  return index === 0 ? "debug-breakpoint-condition" : `debug-breakpoint-condition-${file}-${line}`;
}
