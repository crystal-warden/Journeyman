import { describe, expect, it } from "vitest";
import indexHtml from "../index.html?raw";

describe("the page shell", () => {
  // Tauri adds a nonce to the CSP for each inline <style> or <script> it finds in index.html, and once style-src holds
  // a nonce the browser ignores 'unsafe-inline': the <style> elements CodeMirror injects at run time are then blocked
  // and the editor loses its layout (line numbers above the code, seen in a Windows build).
  it("has no inline style or script, so injected styles stay allowed", () => {
    const markup = indexHtml.replace(/<!--[\s\S]*?-->/g, "");
    expect(markup).not.toMatch(/<style[\s>]/i);
    expect(markup).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i);
  });
});
