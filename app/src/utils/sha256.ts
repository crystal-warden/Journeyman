import { toHex } from "./encoding";

/**
 * The one sha256 in the app. The ledger chain, the flow-progress staleness check, the session's flow identity, the
 * guard's policy identity and the other hashes shown or compared in the app all hash with these two functions, and
 * the Rust side hashes the same way (src-tauri/src/encoding.rs). Two implementations would eventually disagree on
 * some input, and every consumer here treats hash equality as fact.
 */

/** The SHA-256 of bytes, as lowercase hex. */
export async function sha256HexOfBytes(data: BufferSource): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", data));
}

/** The SHA-256 of a text's UTF-8 bytes, as lowercase hex. */
export function sha256Hex(text: string): Promise<string> {
  return sha256HexOfBytes(new TextEncoder().encode(text));
}
