import { describe, it, expect, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
import { handleFetchError, MentorLoading } from "./useMentor";

/** A download that just finished must not be offered again while its server starts. */
describe("what the mentor says when it cannot answer", () => {
  it("offers the download only when no model is installed", () => {
    const missing = handleFetchError(new TypeError("Failed to fetch"), false);
    expect(missing.action).toBe("download-model");
    const starting = handleFetchError(new TypeError("Failed to fetch"), true);
    expect(starting.action).toBeUndefined();
    expect(starting.text).toContain("The mentor is starting");
  });

  it("says it is starting while the server loads the model (503)", () => {
    const loading = handleFetchError(new MentorLoading("loading"), true);
    expect(loading.action).toBeUndefined();
    expect(loading.text).toContain("model is loading");
  });
});
