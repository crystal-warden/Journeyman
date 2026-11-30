/**
 * The terminal's `serve` grammar, parsed apart from the hook so it can be tested.
 *
 *   serve                         the workspace's only binary, on the book's port 7878
 *   serve -p <package>            one package of a multi-crate workspace (the ch17 intake, the portal)
 *   serve [-p <package>] --port N the port that package's server binds (7870..7899)
 *   serve stop [N]                stop one server, or all of them
 *   serve status                  list what is running
 *
 * The backend re-validates the port range and package name; this parser only gives a clear message
 * for malformed input before anything is invoked.
 */
export type ServeCommand =
  | { kind: "start"; package: string | null; port: number | null }
  | { kind: "stop"; port: number | null }
  | { kind: "status" }
  | { kind: "error"; message: string };

const USAGE = "usage: serve [-p <package>] [--port <7870-7899>] | serve stop [<port>] | serve status";

export function isServeCommand(cmd: string): boolean {
  return cmd === "serve" || cmd.startsWith("serve ");
}

export function parseServeCommand(cmd: string): ServeCommand {
  const parts = cmd.trim().split(/\s+/).slice(1);
  if (parts[0] === "status") {
    return parts.length === 1 ? { kind: "status" } : { kind: "error", message: USAGE };
  }
  if (parts[0] === "stop") {
    if (parts.length === 1) return { kind: "stop", port: null };
    const port = parsePort(parts[1]);
    return parts.length === 2 && port !== null ? { kind: "stop", port } : { kind: "error", message: USAGE };
  }
  let pkg: string | null = null;
  let port: number | null = null;
  for (let i = 0; i < parts.length; i++) {
    const flag = parts[i];
    const value = parts[i + 1];
    if ((flag === "-p" || flag === "--package") && value && !value.startsWith("-")) {
      pkg = value;
      i++;
    } else if (flag === "--port" && value) {
      port = parsePort(value);
      if (port === null) return { kind: "error", message: `not a port: ${value}` };
      i++;
    } else {
      return { kind: "error", message: USAGE };
    }
  }
  return { kind: "start", package: pkg, port };
}

function parsePort(s: string): number | null {
  if (!/^\d{1,5}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 && n < 65536 ? n : null;
}
