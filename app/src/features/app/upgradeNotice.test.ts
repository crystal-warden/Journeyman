import { describe, expect, it, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => {
    throw new Error("no shell");
  }),
  convertFileSrc: (p: string) => p,
}));
import { upgradeNotice } from "./useAppMentor";
import { recentTurns } from "../mentor/learnerContext";

describe("the outdated-model offer", () => {
  it("names the old model and the current one, with the download, and never reaches the model as conversation", () => {
    const notice = upgradeNotice("Qwen2.5-3B-Instruct-Q4_K_M.gguf");
    expect(notice.text).toMatch(/older model, Qwen2\.5-3B-Instruct-Q4_K_M,/);
    expect(notice.text).toMatch(/Qwen3-4B-Instruct-2507/);
    expect(notice.text).toMatch(/2\.5 GB/);
    expect(notice.action).toBe("download-model");
    expect(recentTurns([notice, { id: "u-1", sender: "user", text: "What is a list?", timestamp: "" }])).toEqual([
      { role: "user", content: "What is a list?" },
    ]);
  });
});
