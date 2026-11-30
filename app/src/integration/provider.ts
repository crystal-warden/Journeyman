/**
 * The integration-provider seam — the socket an enterprise platform (LMS) plugs into, exactly the
 * way the routing kernel is a plug. The desktop stays the execution environment; a provider only
 * supplies IDENTITY (who the learner is, via the platform's SSO) and a SINK for learning RECORDS
 * (xAPI statements → the platform's LRS / gradebook).
 *
 * Two properties are load-bearing and enforced by this shape:
 *
 *  1. **Fails to floor.** The default is `noneProvider`: no identity, no egress. The bare shell and
 *     the offline consumer build run on it, so `verify:shell` stays green and Journeyman works fully
 *     offline. Integration is additive, never a dependency.
 *
 *  2. **The mentor/sandbox no-egress guarantee is untouched.** A provider's egress is a SEPARATE,
 *     host-configured, authenticated channel carrying learning records ONLY — never mentor chat,
 *     never the sandbox. It rides the ledger's existing "explicit, reviewable export" discipline
 *     (buildScopeExport / coverage.buildExport): records leave only through this deliberate sink.
 *
 * The concrete LTI 1.3 provider (OIDC launch, NRPS roster, AGS grade passback, xAPI-to-LRS) is a
 * separate, security-sensitive build that must be verified against a real LMS + a launch broker;
 * this interface is what it implements.
 */

import type { XapiActor, XapiStatement } from "./xapi";

export interface IntegrationProvider {
  /** Stable id of the integration ("none", "lti-1.3", ...) — recorded so behavior is attributable. */
  readonly id: string;
  /**
   * The learner's identity for this session, resolved at launch from the platform's SSO — or null
   * when unintegrated. The offline product has no PII of its own; identity comes from the platform.
   */
  actor(): XapiActor | null;
  /**
   * Transmit learning records to the platform. The ONLY egress path, and a deliberate one: records
   * are handed here explicitly, never streamed. `noneProvider` does nothing — the offline default.
   */
  emit(statements: XapiStatement[]): Promise<void>;
}

/**
 * The default: a fully offline, no-identity, NO-EGRESS provider. Present so the seam always has a
 * value and the shell never has to null-check an integration; `emit` is a no-op, so nothing a
 * learner does can leave the device through it. This is the provider the bare shell and the
 * consumer build ship with.
 */
export const noneProvider: IntegrationProvider = {
  id: "none",
  actor: () => null,
  emit: async () => {
    /* offline default — no egress by construction */
  },
};
