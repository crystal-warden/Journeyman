import { describe, expect, it } from "vitest";
import { isServeCommand, parseServeCommand } from "./serveCommand";

describe("serve command grammar", () => {
  it("keeps the book's bare form", () => {
    expect(parseServeCommand("serve")).toEqual({ kind: "start", package: null, port: null });
    expect(parseServeCommand("serve stop")).toEqual({ kind: "stop", port: null });
  });

  it("names a package and its port for a multi-crate workspace", () => {
    expect(parseServeCommand("serve -p defect-intake --port 7879")).toEqual({
      kind: "start",
      package: "defect-intake",
      port: 7879,
    });
    expect(parseServeCommand("serve --port 7878 -p supplier-portal")).toEqual({
      kind: "start",
      package: "supplier-portal",
      port: 7878,
    });
  });

  it("stops one server or lists them", () => {
    expect(parseServeCommand("serve stop 7879")).toEqual({ kind: "stop", port: 7879 });
    expect(parseServeCommand("serve status")).toEqual({ kind: "status" });
  });

  it("refuses malformed input with the usage line", () => {
    for (const bad of ["serve -p", "serve --port x", "serve stop nine", "serve now", "serve -p --port 1"]) {
      expect(parseServeCommand(bad).kind).toBe("error");
    }
  });

  it("recognizes serve commands and nothing else", () => {
    expect(isServeCommand("serve")).toBe(true);
    expect(isServeCommand("serve stop 7878")).toBe(true);
    expect(isServeCommand("server")).toBe(false);
    expect(isServeCommand("cargo run")).toBe(false);
  });
});
