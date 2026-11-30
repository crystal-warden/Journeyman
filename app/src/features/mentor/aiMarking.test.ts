import { describe, expect, it } from "vitest";
import { aiAttributes, markedClipboardHtml, watermarkVerdict, type AiProvenance } from "./aiMarking";

const p: AiProvenance = {
  generator: "Journeyman mentor",
  digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
  model: "Qwen3-4B-Instruct-2507-Q4_K_M",
  created: "2026-10-22T12:00:00Z",
  sha256: "ab".repeat(32),
  key: "cd".repeat(32),
  sig: "ef".repeat(64),
};

describe("marking the mentor's text", () => {
  it("marks the message element machine-readably", () => {
    const a = aiAttributes(p);
    expect(a["data-ai-generated"]).toBe("true");
    expect(a["data-ai-digital-source-type"]).toContain("trainedAlgorithmicMedia");
    expect(a["data-ai-signature"]).toBe(p.sig);
    expect(aiAttributes(undefined)).toEqual({});
  });

  it("puts the signed provenance in the copied HTML, escapes the text, and adds nothing invisible to it", () => {
    const html = markedClipboardHtml('if a < b: print("x")', p, true);
    expect(html).toContain('data-ai-generated="true"');
    expect(html).toContain("if a &lt; b: print(&quot;x&quot;)");
    expect(html).not.toMatch(/[\u200b-\u200d\u2060\ufeff]/);
    const json = JSON.parse(html.match(/<script type="application\/ld\+json">(.*)<\/script>/)![1]);
    expect(json.digitalSourceType).toBe(p.digitalSourceType);
    expect(json.provenance).toEqual({ sha256: p.sha256, key: p.key, signature: p.sig });
    expect(json.isPartOfWholeAnswer).toBe(true);
  });

  it("cannot be broken out of by a closing script tag in the answer", () => {
    const html = markedClipboardHtml("x", { ...p, model: "</script><b>" }, false);
    expect(html.match(/<\/script>/g)).toHaveLength(1);
  });

  it("says what the watermark shows, and when a text is too short to tell", () => {
    expect(watermarkVerdict({ words: 12, green: 9, z: 1.7, found: false })).toMatch(/too short.*12/);
    expect(watermarkVerdict({ words: 63, green: 52, z: 5.17, found: true })).toMatch(/carry .*z 5\.2 over 63/);
    expect(watermarkVerdict({ words: 63, green: 33, z: 0.38, found: false })).toMatch(/do not show/);
  });
});
