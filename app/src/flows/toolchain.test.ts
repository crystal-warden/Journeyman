import { describe, it, expect } from "vitest";
import { toolchainFrom, toolchainEvents, activeToolchain, type ToolchainManifest } from "./toolchain";
import { RUST_TOOLCHAIN_FIXTURE } from "./__fixtures__/rustToolchain";

const RUST: ToolchainManifest = {
  kind: "rust",
  id: "rust-1.97.0",
  binary: "cargo",
  entry_file: "src/main.rs",
  entry_event: "main_rs_opened",
  commands: [
    {
      name: "check",
      argv: ["check"],
      events: {
        rerun: "cargo_check_rerun",
        passed: "cargo_check_passed",
        failed: "cargo_check_failed",
      },
    },
    {
      name: "add",
      argv: ["add"],
      events: { ok: "cargo_add_ok", failed: "cargo_add_failed" },
    },
  ],
  events: ["rustc_version_checked"],
};

describe("toolchainFrom", () => {
  it("returns the toolchain for a real kind", () => {
    expect(toolchainFrom(RUST)?.kind).toBe("rust");
  });

  it("is null for the bare-shell / reading-only paths", () => {
    expect(toolchainFrom(undefined)).toBeNull();
    expect(toolchainFrom(null)).toBeNull();
    expect(toolchainFrom({ kind: "none" })).toBeNull();
  });
});

describe("toolchainEvents — the verbs to union into the accepted vocabulary", () => {
  it("collects entry, command, and extra event verbs, deduped", () => {
    expect(new Set(toolchainEvents(RUST))).toEqual(
      new Set([
        "main_rs_opened",
        "cargo_check_rerun",
        "cargo_check_passed",
        "cargo_check_failed",
        "cargo_add_ok",
        "cargo_add_failed",
        "rustc_version_checked",
      ]),
    );
  });

  it("is empty for no toolchain", () => {
    expect(toolchainEvents(null)).toEqual([]);
    expect(toolchainEvents({ kind: "python" })).toEqual([]);
  });
});

describe("activeToolchain — the shell's single answer to 'which compile loop'", () => {
  it("is null with no pack / no declaration — the shell names no default language", () => {
    expect(activeToolchain(undefined)).toBeNull();
    expect(activeToolchain(null)).toBeNull();
  });

  it("is null for an EXPLICIT opt-out — no compile surface (kind:none)", () => {
    expect(activeToolchain({ kind: "none" })).toBeNull();
  });

  it("passes through a real declaration for generic execution", () => {
    const py: ToolchainManifest = { kind: "python", binary: "python3" };
    expect(activeToolchain(py)).toBe(py);
  });

  it("the Rust fixture reproduces the old cargo grammar and setup verbs", () => {
    expect(RUST_TOOLCHAIN_FIXTURE.commands?.map((c) => c.name)).toEqual([
      "check",
      "build",
      "run",
      "test",
      "add",
      "new",
      "install",
      "rustc",
    ]);
    expect(RUST_TOOLCHAIN_FIXTURE.entry_event).toBe("main_rs_opened");
    expect(RUST_TOOLCHAIN_FIXTURE.events).toContain("rustup_install_invoked");
  });
});
