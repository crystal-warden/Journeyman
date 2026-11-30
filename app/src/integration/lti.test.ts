import { describe, it, expect } from "vitest";
import { ltiProvider, parseLtiLaunch, type LtiConfig } from "./lti";
import type { XapiStatement } from "./xapi";

const launch = {
  iss: "https://lms.example.edu",
  sub: "user-42",
  name: "Jamie Learner",
  email: "jamie@example.edu",
};

const stmt: XapiStatement = {
  actor: { objectType: "Agent", account: { homePage: "x", name: "y" } },
  verb: { id: "http://adlnet.gov/expapi/verbs/passed", display: { "en-US": "passed" } },
  object: { objectType: "Activity", id: "https://journeyman.dev/xapi/activity/ch01" },
  timestamp: "2026-08-02T00:00:00.000Z",
};

type Capture = { url: string; init: { method: string; headers: Record<string, string>; body: string } };
function capturing(): { posts: Capture[]; transport: NonNullable<LtiConfig["transport"]> } {
  const posts: Capture[] = [];
  return {
    posts,
    transport: async (url, init) => {
      posts.push({ url, init });
      return { ok: true, status: 200 };
    },
  };
}

describe("LTI 1.3 provider (prototype)", () => {
  it("maps a launch to a privacy-preserving xAPI actor (account, not email)", () => {
    expect(ltiProvider({ launch }).actor()).toEqual({
      objectType: "Agent",
      name: "Jamie Learner",
      account: { homePage: "https://lms.example.edu", name: "user-42" },
    });
  });

  it("emits statements to the configured LRS with the right headers", async () => {
    const { posts, transport } = capturing();
    const provider = ltiProvider({
      launch,
      lrsEndpoint: "https://lrs.example.edu/xapi/statements",
      lrsAuth: "Basic abc",
      transport,
    });
    await provider.emit([stmt]);
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toContain("/xapi/statements");
    expect(posts[0].init.headers["X-Experience-API-Version"]).toBe("1.0.3");
    expect(posts[0].init.headers.Authorization).toBe("Basic abc");
    expect(JSON.parse(posts[0].init.body)).toHaveLength(1);
  });

  it("does not egress when no LRS is configured (floor)", async () => {
    const { posts, transport } = capturing();
    await ltiProvider({ launch, transport }).emit([stmt]);
    expect(posts).toHaveLength(0);
  });

  it("throws if the LRS rejects the statements", async () => {
    const provider = ltiProvider({
      launch,
      lrsEndpoint: "https://lrs.example.edu/xapi/statements",
      transport: async () => ({ ok: false, status: 401 }),
    });
    await expect(provider.emit([stmt])).rejects.toThrow(/401/);
  });

  it("parseLtiLaunch decodes id_token claims (unverified prototype)", () => {
    const b64url = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const payload = { iss: "https://lms", sub: "u1", name: "N", aud: "client-1" };
    const jwt = `header.${b64url(JSON.stringify(payload))}.sig`;
    expect(parseLtiLaunch(jwt)).toEqual({
      iss: "https://lms",
      sub: "u1",
      name: "N",
      email: undefined,
    });
    expect(parseLtiLaunch("garbage")).toBeNull();
  });
});
