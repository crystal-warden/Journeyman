import { describe, expect, it } from "vitest";
import vectors from "../ledger/__fixtures__/encoding_vectors.json";
import { b64urlDecode, b64urlEncode, fromHex, toHex } from "./encoding";
import { sha256Hex, sha256HexOfBytes } from "./sha256";

// The same file is read by src-tauri/src/encoding.rs, so the webview and the backend accept and refuse the same text.
describe("hex", () => {
  it("encodes the shared vectors", () => {
    for (const c of vectors.hex_encode) expect(toHex(Uint8Array.from(c.bytes))).toBe(c.hex);
  });

  it("encodes the bytes of an ArrayBuffer too", () => {
    expect(toHex(Uint8Array.from([1, 2, 254]).buffer)).toBe("0102fe");
  });

  it("decodes the shared vectors and refuses the rest", () => {
    for (const c of vectors.hex_decode) {
      const got = fromHex(c.text, c.length);
      expect(got === null ? null : [...got], JSON.stringify(c.text)).toEqual(c.bytes);
    }
  });
});

describe("base64url", () => {
  it("encodes the shared vectors without padding and decodes them back", () => {
    for (const c of vectors.b64url) {
      expect(b64urlEncode(Uint8Array.from(c.bytes))).toBe(c.text);
      expect([...b64urlDecode(c.text)]).toEqual(c.bytes);
    }
  });

  it("decodes text that still has its padding", () => {
    expect([...b64urlDecode("-_8=")]).toEqual([251, 255]);
    expect([...b64urlDecode("Zg==")]).toEqual([102]);
  });

  it("refuses the shared text that is not base64url", () => {
    for (const text of vectors.b64url_refused) expect(() => b64urlDecode(text), text).toThrow();
  });
});

describe("sha256", () => {
  it("hashes the UTF-8 bytes of a text as lowercase hex", async () => {
    expect(await sha256Hex("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(await sha256HexOfBytes(new TextEncoder().encode("abc"))).toBe(await sha256Hex("abc"));
  });
});
