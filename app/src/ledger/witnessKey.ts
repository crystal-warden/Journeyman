/**
 * The witness's signing key: the one key a person uses to countersign other learners' records
 * (see witness.ts).
 *
 * It is an ECDSA P-256 key the backend keeps in a file in the ledger folder, beside the device key
 * (src-tauri/src/ledger/witness_key.rs). The webview holds no key object: it asks the backend for the public half
 * and for each signature, so the private half is not in the learner records, not in a private backup, and nothing
 * here stores a key. That matters on macOS, where WebKit wraps every WebCrypto key stored in IndexedDB with a
 * "WebCrypto Master Key" in the login keychain, and a differently signed build can read it only after the keychain
 * password prompt (seen in a demo run). Its public half goes into every countersignature it makes, so a
 * reader can see that one witness signed several records.
 *
 * Delete My Data removes it with the rest of the ledger folder, and the next countersignature comes from a new key;
 * the ones already sent still verify, since each carries its own public key. So do those made with the WebCrypto key
 * this app kept in IndexedDB before, which is never read again (reading it is what asked for the password).
 *
 * Where there is no backend (the tests, the browser preview), the key lives in memory for the session and
 * `persistent` says so.
 */
import { invoke } from "@tauri-apps/api/core";
import { generateSigner, type Signer } from "./countersign";
import { b64urlDecode } from "../utils/encoding";
import { sha256HexOfBytes } from "../utils/sha256";

export interface WitnessKey {
  signer: Signer;
  /** False when the key lasts only for this session (no backend to keep it). */
  persistent: boolean;
}

const isTauri =
  typeof window !== "undefined" &&
  (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !== undefined;

let memory: Promise<Signer> | null = null;

/** The backend's witness key as a signer: its public JWK, and signatures as 64-byte r||s. */
function backendSigner(publicKeyJwk: JsonWebKey): Signer {
  return {
    publicKeyJwk,
    sign: async (message) => Uint8Array.from(await invoke<number[]>("witness_sign", { message: Array.from(message) })),
  };
}

/** This person's witness key, made by the backend the first time it is needed. */
export async function witnessKey(): Promise<WitnessKey> {
  if (isTauri) return { signer: backendSigner(await invoke<JsonWebKey>("witness_public_key")), persistent: true };
  memory ??= generateSigner();
  return { signer: await memory, persistent: false };
}

/**
 * A short, stable name for a public key, so a witness can tell people which key is theirs: the first four bytes of
 * the SHA-256 of the uncompressed point (0x04 || x || y), which is what WebCrypto's raw export of the key is.
 */
export async function keyFingerprint(publicKeyJwk: JsonWebKey): Promise<string> {
  const x = b64urlDecode(publicKeyJwk.x ?? "");
  const y = b64urlDecode(publicKeyJwk.y ?? "");
  const raw = new Uint8Array(1 + x.length + y.length);
  raw[0] = 4;
  raw.set(x, 1);
  raw.set(y, 1 + x.length);
  return (await sha256HexOfBytes(raw)).slice(0, 8);
}
