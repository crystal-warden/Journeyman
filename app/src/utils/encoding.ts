/**
 * The one hex and base64url code in the app. A hash, a key or a signature written as text is encoded and decoded
 * here and nowhere else. The Rust side has the same rules (src-tauri/src/encoding.rs) and both sides are tested
 * against one vector file (ledger/__fixtures__/encoding_vectors.json).
 */

/** Bytes as lowercase hex, two characters a byte. */
export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Hex text as exactly `byteLength` bytes, or null. Only the digits 0 to 9 and the letters a to f in either case are
 * accepted, and the text must be exactly two characters a byte, so no sign, space or prefix is skipped over.
 */
export function fromHex(text: string, byteLength: number): Uint8Array<ArrayBuffer> | null {
  if (text.length !== 2 * byteLength || /[^0-9a-f]/i.test(text)) return null;
  const out = new Uint8Array(byteLength);
  for (let i = 0; i < byteLength; i++) out[i] = parseInt(text.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** Bytes as base64url without padding (RFC 7515), as a JWK's coordinates are written. */
export function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Base64url text, with or without padding, as bytes. Text that is not base64url throws. */
export function b64urlDecode(text: string): Uint8Array<ArrayBuffer> {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}
