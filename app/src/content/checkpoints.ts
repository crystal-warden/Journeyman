/**
 * Checkpoint protocol v1 parser and formatting helpers.
 *
 * A program writes a marker line to stderr when reaching a checkpoint:
 * \u001eJM-CHECKPOINT/1 {"file": "receive/src/main.rs", "line": 42, "label": "after the loop", "values": [{"name": "total", "value": "44"}]}
 *
 * Resume line written to stdin:
 * \u001eJM-CONTINUE
 */

export interface CheckpointValue {
  name: string;
  value: string;
}

export interface Checkpoint {
  file: string;
  line: number;
  label?: string;
  values: CheckpointValue[];
}

export const CHECKPOINT_PREFIX = "\u001eJM-CHECKPOINT/1 ";
export const CONTINUE_COMMAND = "\u001eJM-CONTINUE";

/**
 * Parses a single line for a checkpoint marker protocol v1.
 * Returns Checkpoint object if valid, or null for anything else (including malformed JSON).
 */
export function parseCheckpoint(line: string): Checkpoint | null {
  if (!line.startsWith(CHECKPOINT_PREFIX)) {
    return null;
  }

  const rawJson = line.slice(CHECKPOINT_PREFIX.length).trimEnd();
  try {
    const data = JSON.parse(rawJson);
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      return null;
    }

    if (typeof data.file !== "string" || !data.file) {
      return null;
    }

    if (typeof data.line !== "number" || !Number.isInteger(data.line) || data.line <= 0) {
      return null;
    }

    let label: string | undefined = undefined;
    if ("label" in data && data.label !== undefined) {
      if (typeof data.label !== "string") {
        return null;
      }
      label = data.label;
    }

    if (!Array.isArray(data.values)) {
      return null;
    }

    const values: CheckpointValue[] = [];
    for (const item of data.values) {
      if (
        typeof item !== "object" ||
        item === null ||
        Array.isArray(item) ||
        typeof item.name !== "string" ||
        typeof item.value !== "string"
      ) {
        return null;
      }
      values.push({ name: item.name, value: item.value });
    }

    return {
      file: data.file,
      line: data.line,
      ...(label !== undefined ? { label } : {}),
      values,
    };
  } catch {
    return null;
  }
}

/**
 * Readable line for interactive stream output when paused:
 * ⏸ checkpoint at receive/src/main.rs:42 (after the loop)
 */
export function formatInteractiveCheckpoint(cp: Checkpoint): string {
  const labelSuffix = cp.label ? ` (${cp.label})` : "";
  return `⏸ checkpoint at ${cp.file}:${cp.line}${labelSuffix}`;
}

/**
 * Readable line for non-interactive output (test, build, check):
 * checkpoint at receive/src/main.rs:42: total = 44, pallets = 1
 */
export function formatNonInteractiveCheckpoint(cp: Checkpoint): string {
  if (cp.values.length === 0) {
    return `checkpoint at ${cp.file}:${cp.line}`;
  }
  const vals = cp.values.map((v) => `${v.name} = ${v.value}`).join(", ");
  return `checkpoint at ${cp.file}:${cp.line}: ${vals}`;
}
