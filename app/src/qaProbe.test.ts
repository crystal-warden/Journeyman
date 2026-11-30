import { describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => {
    throw new Error("no shell");
  }),
  convertFileSrc: (p: string) => p,
}));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "0.1.0" }));
import { parityProbe } from "./qaProbe";

describe("the QA bridge's parity probe", () => {
  it("reports the floor policy's pinned hash, and contains each part's failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    const p = await parityProbe("python");
    expect((p.guard as { policyHash: string }).policyHash).toBe(
      "97c457331fb400b4c38cf4a243bfddbcb345d80ffb6a912536bd7961d5b5ddbe",
    );
    expect((p.guard as { crisisRule: string }).crisisRule).toBe("self-harm");
    expect(p.pack).toHaveProperty("error");
    expect(p.watermark).toHaveProperty("error");
    expect(p.mentor).toHaveProperty("error");
    vi.unstubAllGlobals();
  });
});
