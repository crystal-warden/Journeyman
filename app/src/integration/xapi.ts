/**
 * Ledger → xAPI (Experience API / "Tin Can") — the interop seam to enterprise learning analytics.
 *
 * Journeyman's practice ledger (src/ledger/chain.ts) is a hash-chained record of work the app
 * OBSERVED. xAPI is the 1EdTech/ADL standard an LMS or LRS ingests. This module is the PURE mapper
 * between them: one xAPI statement per observed event, carrying the record's chain hash as
 * provenance so a statement is traceable back to the exact ledger entry it came from.
 *
 * It is deliberately pure and side-effect-free — no network, no identity invention. The ACTOR is
 * supplied by the integration provider (the LMS owns identity via SSO; the offline product has no
 * PII to leak), and TRANSMISSION is a separate, deliberate act done by a provider's sink
 * (src/integration/provider.ts), never here.
 */

import type { SessionRecord, WorkEvent, EventKind } from "../ledger/chain";

/** An xAPI actor — supplied by the integration (the LMS's account), never fabricated locally. */
export interface XapiActor {
  objectType?: "Agent";
  name?: string;
  /** An LMS account identity; the privacy-preserving alternative to an email (mbox). */
  account?: { homePage: string; name: string };
}

export interface XapiVerb {
  id: string;
  display: Record<string, string>;
}

export interface XapiActivity {
  objectType: "Activity";
  id: string;
  definition?: {
    name?: Record<string, string>;
    type?: string;
  };
}

export interface XapiResult {
  success?: boolean;
  completion?: boolean;
  score?: { raw?: number; min?: number; max?: number; scaled?: number };
  response?: string;
  extensions?: Record<string, unknown>;
}

export interface XapiStatement {
  actor: XapiActor;
  verb: XapiVerb;
  object: XapiActivity;
  result?: XapiResult;
  context?: { extensions?: Record<string, unknown> };
  timestamp: string;
}

/** ADL standard verb IRIs — one per ledger EventKind. */
const VERBS: Record<EventKind, XapiVerb> = {
  compile_ok: verb("passed"),
  compile_failed: verb("failed"),
  quiz_graded: verb("answered"),
  exercise_passed: verb("passed"),
  flow_step: verb("progressed"),
  workspace_commit: verb("submitted"),
};

function verb(word: string): XapiVerb {
  return {
    id: `http://adlnet.gov/expapi/verbs/${word}`,
    display: { "en-US": word },
  };
}

/** Default IRI base for lesson activities. A deployment may override it to its own namespace. */
export const DEFAULT_ACTIVITY_BASE = "https://journeyman.dev/xapi/activity/";
/** Extension IRIs carrying the ledger's chain provenance — what makes a statement auditable. */
export const EXT_RECORD_HASH = "https://journeyman.dev/xapi/ext/recordHash";
export const EXT_FLOW_HASH = "https://journeyman.dev/xapi/ext/flowHash";
export const EXT_EVENT_DETAIL = "https://journeyman.dev/xapi/ext/eventDetail";

function activityFor(event: WorkEvent, record: SessionRecord, base: string): XapiActivity {
  const id = event.chapterId ?? record.chapterId;
  return {
    objectType: "Activity",
    id: base + encodeURIComponent(id),
    definition: {
      name: { "en-US": id },
      type: "http://adlnet.gov/expapi/activities/lesson",
    },
  };
}

/** A finite score parsed from a `quiz_graded` detail ("85", "0.9", "3/5"), or null if unparseable. */
function parseScore(detail: string | undefined): number | null {
  if (!detail) return null;
  const frac = detail.match(/^\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/);
  if (frac) {
    const denom = Number(frac[2]);
    return denom ? Number(frac[1]) / denom : null;
  }
  const n = Number(detail.trim());
  return Number.isFinite(n) ? n : null;
}

function resultFor(event: WorkEvent): XapiResult | undefined {
  switch (event.kind) {
    case "compile_ok":
      return { success: true };
    case "compile_failed":
      return { success: false };
    case "exercise_passed":
      return { success: true, completion: true };
    case "quiz_graded": {
      const s = parseScore(event.detail);
      if (s === null) return event.detail ? { response: event.detail } : undefined;
      // A 0..1 value is a scaled score; a larger value is a raw score.
      return s <= 1 ? { score: { scaled: s } } : { score: { raw: s } };
    }
    case "workspace_commit":
      return event.detail ? { response: event.detail } : undefined;
    case "flow_step":
      // The detour detail ({via, mode, score, ...}) rides as an extension, not a bare string.
      return event.detail ? { extensions: { [EXT_EVENT_DETAIL]: safeJson(event.detail) } } : undefined;
  }
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

/** Map ONE observed ledger event to an xAPI statement, with chain provenance in context. */
export function eventToStatement(
  event: WorkEvent,
  record: SessionRecord,
  actor: XapiActor,
  base: string = DEFAULT_ACTIVITY_BASE,
): XapiStatement {
  const result = resultFor(event);
  return {
    actor,
    verb: VERBS[event.kind],
    object: activityFor(event, record, base),
    ...(result ? { result } : {}),
    context: {
      extensions: {
        [EXT_RECORD_HASH]: record.hash,
        [EXT_FLOW_HASH]: record.flowHash,
      },
    },
    timestamp: new Date(event.t).toISOString(),
  };
}

/**
 * Map a whole session record to xAPI statements — one per observed event. Empty when the session
 * recorded nothing. The caller (a provider sink) decides whether and where to transmit them.
 */
export function ledgerToXapi(
  record: SessionRecord,
  actor: XapiActor,
  base: string = DEFAULT_ACTIVITY_BASE,
): XapiStatement[] {
  return record.events.map((e) => eventToStatement(e, record, actor, base));
}
