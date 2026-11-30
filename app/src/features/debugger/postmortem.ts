import { create } from "zustand";
import { pythonDebug } from "./pythonDebugger";

/**
 * A failed run, run again under jmdebug's post-mortem (`debug --postmortem ...`): the lines of the learner's code
 * that ran, the lines of those files that could have run and did not, and, for each failure, the shapes of the values
 * in its frames. Evidence about that one run, shown as such; it is never merged into the code map.
 */

/** What a value was when the failure happened: its type, and its size and keys where it has them. */
export interface ValueShape {
  type: string;
  value?: string;
  length?: number;
  keys?: string[];
  item_types?: string[];
  attributes?: string[];
}

export interface PostmortemFrame {
  file: string;
  line: number;
  function: string;
  values: Record<string, ValueShape>;
}

export interface PostmortemReport {
  lines: Record<string, number[]>;
  not_run?: Record<string, number[]>;
  failures: { test: string; error: string; frames: PostmortemFrame[] }[];
}

interface PostmortemState {
  /** The terminal command that runs the last failed run again under the post-mortem, for the chapter it failed in. */
  rerun: { command: string; chapterId: string | null } | null;
  report: PostmortemReport | null;
  /** The chapter whose failed run the report is about. */
  chapterId: string | null;
  offer: (command: string | null, chapterId: string | null) => void;
  clear: () => void;
}

export const usePostmortem = create<PostmortemState>((set) => ({
  rerun: null,
  report: null,
  chapterId: null,
  offer: (command, chapterId) => set({ rerun: command ? { command, chapterId } : null, report: null, chapterId }),
  clear: () => set({ rerun: null, report: null, chapterId: null }),
}));

pythonDebug.subscribe((event) => {
  if (event.event === "postmortem" && event.report) {
    usePostmortem.setState({ report: event.report as PostmortemReport });
  }
});

/** The post-mortem command for a failed `run` or `test` with these arguments, or null for any other command. */
export function postmortemCommand(subcommand: string, args: string[]): string | null {
  const quoted = args.map((a) => (/\s/.test(a) ? `"${a}"` : a));
  if (subcommand === "run" && args.length > 0 && args[0] !== "-c")
    return ["debug", "--postmortem", ...quoted].join(" ");
  if (subcommand === "test")
    return ["debug", "--postmortem", "-m", "unittest", ...quoted.filter((a) => a !== "-v")].join(" ");
  return null;
}

/** Line numbers as short ranges: [3, 7, 8, 9] is "3, 7–9", each range with the line it starts at. */
export function ranges(lines: number[]): { start: number; text: string }[] {
  const out: { start: number; text: string }[] = [];
  const sorted = [...lines].sort((a, b) => a - b);
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === sorted[j] + 1) j++;
    out.push({ start: sorted[i], text: i === j ? `${sorted[i]}` : `${sorted[i]}–${sorted[j]}` });
    i = j + 1;
  }
  return out;
}

/** A value's shape in words: `int 4`, `dict, 1 key: 'vendor'`, `list of 3 (int)`, `str of 5: 'hello'`. */
export function describeShape(shape: ValueShape): string {
  const { type, value, length, keys, item_types, attributes } = shape;
  if (length === undefined) {
    if (value !== undefined) return `${type} ${value}`;
    return attributes ? `${type} with ${attributes.join(", ") || "no attributes"}` : type;
  }
  if (keys) {
    const more = length > keys.length ? ", …" : "";
    return `${type}, ${length} ${length === 1 ? "key" : "keys"}${keys.length ? `: ${keys.join(", ")}${more}` : ""}`;
  }
  if (item_types) return `${type} of ${length}${item_types.length ? ` (${item_types.join(", ")})` : ""}`;
  return `${type} of ${length}${value !== undefined ? `: ${value}` : ""}`;
}
