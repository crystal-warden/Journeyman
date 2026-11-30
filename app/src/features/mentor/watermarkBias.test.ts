import { afterEach, describe, expect, it, vi } from "vitest";
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
// The module reads the window when it loads: these tests run as the app does.
(globalThis as unknown as { window: unknown }).window = { __TAURI_INTERNALS__: {} };
const { watermarkBias } = await import("./aiMarking");

const ENDPOINT = "http://127.0.0.1:36471/v1/chat/completions";
const props = (body: unknown, ok = true) => vi.fn(async () => ({ ok, json: async () => body }));
/** The app's answers: this launch's key for the server, and `bias` for the watermark. */
const answers = (bias: unknown) => (cmd: string) =>
  Promise.resolve(cmd === "mentor_server_key" ? "launch-key" : cmd === "mentor_server_port" ? 36471 : bias);
const biasCalls = () => invoke.mock.calls.filter(([cmd]) => cmd === "watermark_bias");

describe("the watermark bias sent with a mentor request", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks the app for the served model's bias once, from the server's own /props, with the launch's key", async () => {
    const fetch = props({ model_path: "/models/qwen3-4b.gguf" });
    vi.stubGlobal("fetch", fetch);
    invoke.mockImplementation(answers([[279, 6]]));
    expect(await watermarkBias(ENDPOINT)).toEqual([[279, 6]]);
    expect(await watermarkBias(ENDPOINT)).toEqual([[279, 6]]);
    expect(fetch).toHaveBeenCalledWith("http://127.0.0.1:36471/props", {
      headers: { Authorization: "Bearer launch-key" },
    });
    expect(biasCalls()).toEqual([["watermark_bias", { served: "/models/qwen3-4b.gguf" }]]);
  });

  it("sends none when the server cannot say what it runs, or the app has no bias for it", async () => {
    vi.stubGlobal("fetch", props({}, true));
    expect(await watermarkBias(ENDPOINT)).toBeNull();
    vi.stubGlobal("fetch", props(null, false));
    expect(await watermarkBias(ENDPOINT)).toBeNull();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );
    expect(await watermarkBias(ENDPOINT)).toBeNull();
    vi.stubGlobal("fetch", props({ model_path: "/elsewhere/other.gguf" }));
    invoke.mockImplementation(answers(null));
    expect(await watermarkBias(ENDPOINT)).toBeNull();
  });
});
