/**
 * Following Python's debugger. `breakpoint()` stops a learner's program at pdb's prompt, and pdb prints where it
 * stopped: `> /…/workspaces/python/desk.py(5)tally()`. Each such line moves the editor to that line and, when the
 * Code map tab is open, asks the map about that function: the stop is what happened, the map what the code says.
 */

export interface DebuggerStop {
  path: string;
  line: number;
  function: string;
}

const STOP = /^> (.+)\((\d+)\)(<?[\w.]+>?)\(\)\s*$/gm;

/** Every place pdb says it stopped, in the order printed. */
export function debuggerStops(text: string): DebuggerStop[] {
  return [...text.replace(/\r\n/g, "\n").matchAll(STOP)].map((m) => ({
    path: m[1],
    line: Number(m[2]),
    function: m[3],
  }));
}

/** The workspace file an absolute path names: the longest workspace path it ends with, or null for a file outside
 *  the workspace (the standard library, pdb itself). */
export function toWorkspaceFile(path: string, files: readonly string[]): string | null {
  const p = path.replace(/\\/g, "/");
  let best: string | null = null;
  for (const f of files) {
    if ((p === f || p.endsWith(`/${f}`)) && (!best || f.length > best.length)) best = f;
  }
  return best;
}
