import { describe, it, expect } from "vitest";
import { isLocalUrl, localUrlFrom, useLocalPage } from "./localPage";

describe("the Browser tab's addresses", () => {
  it("opens only http pages on this computer", () => {
    for (const ok of [
      "http://127.0.0.1:7880/",
      "http://127.0.0.1:7880/findings?night=2026-10-14",
      "http://localhost:7880",
      "http://[::1]:7880/docs",
      "http://127.0.0.1",
    ])
      expect(isLocalUrl(ok)).toBe(true);
    for (const no of [
      "https://127.0.0.1:7880/",
      "http://example.com/",
      "http://127.0.0.1.example.com/",
      "file:///etc/passwd",
      "http://192.168.1.10:7880/",
      "javascript:alert(1)",
      "http://127.0.0.1:7880/a b",
    ])
      expect(isLocalUrl(no)).toBe(false);
  });

  it("reads what a learner types in the address bar", () => {
    expect(localUrlFrom("127.0.0.1:7880/board")).toBe("http://127.0.0.1:7880/board");
    expect(localUrlFrom(" localhost:7881 ")).toBe("http://localhost:7881");
    expect(localUrlFrom("example.com")).toBeNull();
    expect(localUrlFrom("https://127.0.0.1:7880/")).toBeNull();
  });

  it("opening a page counts every open, and a page off this computer is never opened", () => {
    const before = useLocalPage.getState().opened;
    useLocalPage.getState().open("http://example.com/");
    expect(useLocalPage.getState().opened).toBe(before);
    useLocalPage.getState().open("http://127.0.0.1:7880/");
    useLocalPage.getState().open("http://127.0.0.1:7880/");
    expect(useLocalPage.getState().url).toBe("http://127.0.0.1:7880/");
    expect(useLocalPage.getState().opened).toBe(before + 2);
  });
});

import { framePageUrl } from "./localPage";

describe("where the Browser tab's frame loads a page", () => {
  it("loads the page itself on macOS and Linux", () => {
    expect(framePageUrl("http://127.0.0.1:7871/a?b=1", false)).toBe("http://127.0.0.1:7871/a?b=1");
  });

  it("goes through the cage on Windows, where the webview cannot reach a caged server's loopback", () => {
    expect(framePageUrl("http://127.0.0.1:7871/a?b=1", true)).toBe("http://jmlocal.localhost/7871/a?b=1");
    expect(framePageUrl("http://localhost:8000", true)).toBe("http://jmlocal.localhost/8000/");
    expect(framePageUrl("http://[::1]:9000/x", true)).toBe("http://jmlocal.localhost/9000/x");
  });
});
