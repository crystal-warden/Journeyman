import { beforeEach, describe, expect, it, vi } from "vitest";
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
// The module reads the window when it loads: these tests run as the app does.
(globalThis as unknown as { window: unknown }).window = { __TAURI_INTERNALS__: {} };
const { mentorChatEndpoint, mentorHeaders, mentorOrigin, resetMentorServerKey, MentorServerNotReady } =
  await import("./mentorServer");

/** What the app answers: this launch's key, and the port its own server reported (or none). */
function app(port: number | null, key = "launch-key") {
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "mentor_server_key") return key;
    if (cmd === "mentor_server_port") return port;
    throw new Error(`unexpected ${cmd}`);
  });
}

/** The mentor's server answers only requests with this launch's key (src-tauri/src/mentor/sidecar.rs server_key). */
describe("the key sent to the mentor's server", () => {
  beforeEach(() => {
    invoke.mockReset();
    resetMentorServerKey();
  });

  it("is sent to the port the app's own server reported, the key asked of the app once", async () => {
    app(36471);
    const json = { "Content-Type": "application/json" };
    expect(await mentorHeaders("http://127.0.0.1:36471/v1/chat/completions", json)).toEqual({
      ...json,
      Authorization: "Bearer launch-key",
    });
    expect(await mentorHeaders("http://127.0.0.1:36471/props")).toEqual({ Authorization: "Bearer launch-key" });
    expect(invoke.mock.calls.filter(([cmd]) => cmd === "mentor_server_key")).toHaveLength(1);
  });

  it("is never sent to any other port, host or server, nor the old fixed 8081", async () => {
    app(36471);
    expect(await mentorHeaders("http://127.0.0.1:8081/v1/chat/completions")).toEqual({});
    expect(await mentorHeaders("http://127.0.0.1:36472/v1/chat/completions")).toEqual({});
    expect(await mentorHeaders("http://localhost:36471/v1/chat/completions")).toEqual({});
    expect(await mentorHeaders("https://example.com/v1/chat/completions")).toEqual({});
    expect(await mentorHeaders("not a url")).toEqual({});
    expect(invoke.mock.calls.some(([cmd]) => cmd === "mentor_server_key")).toBe(false);
  });

  it("is sent nowhere while the server has reported no port", async () => {
    app(null);
    expect(await mentorHeaders("http://127.0.0.1:8081/props", { A: "b" })).toEqual({ A: "b" });
    expect(await mentorHeaders("http://127.0.0.1:36471/props")).toEqual({});
    expect(invoke.mock.calls.some(([cmd]) => cmd === "mentor_server_key")).toBe(false);
  });

  it("follows a restart: the new port gets the key, the old one no longer does", async () => {
    app(40001);
    expect(await mentorHeaders("http://127.0.0.1:40001/props")).toEqual({ Authorization: "Bearer launch-key" });
    app(40002);
    expect(await mentorHeaders("http://127.0.0.1:40001/props")).toEqual({});
    expect(await mentorHeaders("http://127.0.0.1:40002/props")).toEqual({ Authorization: "Bearer launch-key" });
  });

  it("is left out where the app cannot say", async () => {
    invoke.mockRejectedValue(new Error("no backend"));
    expect(await mentorHeaders("http://127.0.0.1:8081/props", { A: "b" })).toEqual({ A: "b" });
  });
});

describe("where the mentor's server is", () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it("is the port the app reports, asked each time", async () => {
    app(40001);
    expect(await mentorOrigin()).toBe("http://127.0.0.1:40001");
    expect(await mentorChatEndpoint()).toBe("http://127.0.0.1:40001/v1/chat/completions");
    app(40002);
    expect(await mentorChatEndpoint()).toBe("http://127.0.0.1:40002/v1/chat/completions");
  });

  it("is an unreachable server, a TypeError like a refused connection, until the server reports its port", async () => {
    app(null);
    await expect(mentorChatEndpoint()).rejects.toBeInstanceOf(MentorServerNotReady);
    await expect(mentorChatEndpoint()).rejects.toBeInstanceOf(TypeError);
  });
});
