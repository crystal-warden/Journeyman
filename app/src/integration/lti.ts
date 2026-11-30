/**
 * LTI 1.3 integration provider — PROTOTYPE of the enterprise-ingest seam (`provider.ts`).
 *
 * What it does, and is tested to do: map an LTI 1.3 launch (the platform's identity claims) to an
 * xAPI actor, and SINK the ledger's xAPI statements to a configured LRS. That is the whole value an
 * LMS wants from Journeyman — "who is this learner" and "here is what they did, in my format."
 *
 * What it deliberately does NOT do yet (the security-sensitive build the seam doc defers, to revisit
 * on a real license request against a live LMS + launch broker):
 *   - verify the launch `id_token` against the platform's JWKS, or run the OIDC third-party-initiated
 *     login (nonce/state). `parseLtiLaunch` decodes claims UNVERIFIED — a real deployment must verify
 *     the JWT first.
 *   - AGS line-item creation / score passback, or NRPS roster retrieval.
 * The seam's floor guarantees still hold: no `lrsEndpoint` ⇒ `emit` is a no-op, so an unconfigured
 * or offline install never egresses.
 */

import type { IntegrationProvider } from "./provider";
import type { XapiActor, XapiStatement } from "./xapi";

/** The identity claims Journeyman needs from an LTI 1.3 launch. A subset of the id_token payload. */
export interface LtiLaunchClaims {
  /** The platform (issuer) — the account homePage in xAPI terms. */
  iss: string;
  /** Stable per-platform user id — the account name. Never a fabricated local identity. */
  sub: string;
  name?: string;
  email?: string;
}

export interface LtiConfig {
  launch: LtiLaunchClaims;
  /** Where `emit` POSTs xAPI statements. Absent ⇒ no egress (floor). */
  lrsEndpoint?: string;
  /** Authorization header value for the LRS (e.g. "Basic …" / "Bearer …"). */
  lrsAuth?: string;
  /** Injectable HTTP for testing; defaults to `fetch`. */
  transport?: (
    url: string,
    init: { method: string; headers: Record<string, string>; body: string },
  ) => Promise<{ ok: boolean; status: number }>;
}

/**
 * Decode the identity claims from an LTI 1.3 `id_token` (a JWT), WITHOUT verifying its signature —
 * prototype only. A production launch MUST verify the token against the platform JWKS before trusting
 * these. Returns null if the token is unparseable.
 */
export function parseLtiLaunch(idToken: string): LtiLaunchClaims | null {
  try {
    const payload = idToken.split(".")[1];
    if (!payload) return null;
    const pad = payload.length % 4 === 0 ? "" : "=".repeat(4 - (payload.length % 4));
    const json = new TextDecoder().decode(
      Uint8Array.from(atob(payload.replace(/-/g, "+").replace(/_/g, "/") + pad), (c) => c.charCodeAt(0)),
    );
    const claims = JSON.parse(json) as Record<string, unknown>;
    if (typeof claims.iss !== "string" || typeof claims.sub !== "string") return null;
    return {
      iss: claims.iss,
      sub: claims.sub,
      name: typeof claims.name === "string" ? claims.name : undefined,
      email: typeof claims.email === "string" ? claims.email : undefined,
    };
  } catch {
    return null;
  }
}

/** An LTI 1.3 provider bound to one verified launch. Implements the `IntegrationProvider` seam. */
export function ltiProvider(config: LtiConfig): IntegrationProvider {
  const { launch } = config;
  return {
    id: "lti-1.3",
    actor(): XapiActor {
      // account (homePage + platform id) rather than email — the privacy-preserving xAPI identity.
      return {
        objectType: "Agent",
        ...(launch.name ? { name: launch.name } : {}),
        account: { homePage: launch.iss, name: launch.sub },
      };
    },
    async emit(statements: XapiStatement[]): Promise<void> {
      if (!config.lrsEndpoint || statements.length === 0) return; // floor: no sink ⇒ no egress
      const send = config.transport ?? defaultTransport;
      const res = await send(config.lrsEndpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Experience-API-Version": "1.0.3", // the LRS statement API version
          ...(config.lrsAuth ? { Authorization: config.lrsAuth } : {}),
        },
        body: JSON.stringify(statements),
      });
      if (!res.ok) {
        throw new Error(`LRS rejected the statements (status ${res.status})`);
      }
    },
  };
}

async function defaultTransport(
  url: string,
  init: { method: string; headers: Record<string, string>; body: string },
): Promise<{ ok: boolean; status: number }> {
  const res = await fetch(url, init);
  return { ok: res.ok, status: res.status };
}
