import { describe, it, expect } from "vitest";
import tauriConf from "../../../src-tauri/tauri.conf.json";

// The Browser tab's limit to this computer is held by the webview's content-security policy as well as by the
// address check: a page that links out of the machine must fail in the frame. This pins that policy.
const csp: string = tauriConf.app.security.csp;
const directive = (name: string) =>
  csp
    .split(";")
    .map((d) => d.trim())
    .find((d) => d.startsWith(`${name} `))
    ?.split(/\s+/)
    .slice(1) ?? [];

describe("the content-security policy", () => {
  it("lets a frame load http pages on this computer, and nothing else", () => {
    const sources = directive("frame-src");
    expect(sources.length).toBeGreaterThan(0);
    // Loopback http, and on Windows the jmlocal scheme, which fetches only loopback, through the cage (local_page.rs).
    for (const source of sources) {
      expect(source).toMatch(/^(http:\/\/(127\.0\.0\.1|localhost|\[::1\]):\*|http:\/\/jmlocal\.localhost)$/);
    }
  });

  it("still forbids the app itself being framed, and plugins", () => {
    expect(directive("frame-ancestors")).toEqual(["'none'"]);
    expect(directive("object-src")).toEqual(["'none'"]);
  });
});
