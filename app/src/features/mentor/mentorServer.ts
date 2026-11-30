import { invoke } from "@tauri-apps/api/core";

/**
 * The mentor's own model server. The app starts it on a port the system picks (src-tauri/src/lib.rs, `--port 0`) and
 * learns the port from the server's own "listening on" line on the stderr of the child it started; the webview asks the
 * app for that port, so it never assumes one. A fixed port was a place any other program could hold first and be sent the
 * launch's key and the learner's prompts.
 */

/** Where the dev browser looks for a model server started by hand, when there is no app to ask. */
const DEV_BROWSER_ORIGIN = "http://127.0.0.1:8081";

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

/** The mentor's server is not up, or has not said where it listens. Like a refused connection, to the mentor panel. */
export class MentorServerNotReady extends TypeError {
  constructor() {
    super("the mentor's model server has not reported its port yet");
  }
}

/**
 * The origin of the mentor's server as the app reports it now, or null while it is starting, stopped, or not running.
 * Asked every time: a restart gives the server a new port. Outside the app (the dev browser), the hand-started server's.
 */
export async function mentorOrigin(): Promise<string | null> {
  if (!isTauri) return DEV_BROWSER_ORIGIN;
  try {
    const port = await invoke<number | null>("mentor_server_port");
    return typeof port === "number" && port > 0 ? `http://127.0.0.1:${port}` : null;
  } catch {
    return null;
  }
}

/** The mentor's chat endpoint now. Throws `MentorServerNotReady`, a TypeError as a refused connection is, when there is none. */
export async function mentorChatEndpoint(): Promise<string> {
  const origin = await mentorOrigin();
  if (!origin) throw new MentorServerNotReady();
  return `${origin}/v1/chat/completions`;
}

let key: Promise<string | null> | null = null;

/**
 * This launch's key for the mentor's server, which the server asks of every request but /health
 * (src-tauri/src/mentor/sidecar.rs `server_key`). Asked of the app once; null outside the app (the dev browser).
 */
function serverKey(): Promise<string | null> {
  key ??= invoke<string>("mentor_server_key").catch(() => null);
  return key;
}

/**
 * The headers for a request to `endpoint`, with the launch's key only when `endpoint` is on the port the app's own
 * server reported. Another server named by VITE_JOURNEYMAN_LLM_ENDPOINT, or any other port, is never sent the key.
 */
export async function mentorHeaders(
  endpoint: string,
  headers: Record<string, string> = {},
): Promise<Record<string, string>> {
  let origin: string;
  try {
    origin = new URL(endpoint).origin;
  } catch {
    return headers;
  }
  if (origin !== (await mentorOrigin())) return headers;
  const k = await serverKey();
  return k ? { ...headers, Authorization: `Bearer ${k}` } : headers;
}

/** Forget the key asked for, for tests. */
export function resetMentorServerKey(): void {
  key = null;
}
