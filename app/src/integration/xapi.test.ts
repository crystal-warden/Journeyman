import { describe, it, expect } from "vitest";
import type { SessionRecord } from "../ledger/chain";
import {
  ledgerToXapi,
  eventToStatement,
  EXT_RECORD_HASH,
  EXT_FLOW_HASH,
  EXT_EVENT_DETAIL,
  DEFAULT_ACTIVITY_BASE,
  type XapiActor,
} from "./xapi";
import { noneProvider } from "./provider";
import providerSource from "./provider.ts?raw";
import xapiSource from "./xapi.ts?raw";

const ACTOR: XapiActor = {
  objectType: "Agent",
  account: { homePage: "https://lms.example.edu", name: "student-42" },
};

function record(events: SessionRecord["events"]): SessionRecord {
  return {
    seq: 1,
    started: 1_000,
    ended: 2_000,
    chapterId: "rust-book@1.0.0:ch04-01-what-is-ownership",
    flowHash: "f".repeat(64),
    events,
    prevHash: "0".repeat(64),
    hash: "a".repeat(64),
  };
}

describe("ledgerToXapi — one statement per observed event, with chain provenance", () => {
  it("maps each EventKind to its ADL verb", () => {
    const rec = record([
      { kind: "compile_ok", t: 1000 },
      { kind: "compile_failed", t: 1100 },
      { kind: "quiz_graded", t: 1200, detail: "85" },
      { kind: "exercise_passed", t: 1300 },
      { kind: "flow_step", t: 1400, detail: "read_error" },
      { kind: "workspace_commit", t: 1500, detail: "wip" },
    ]);
    const verbs = ledgerToXapi(rec, ACTOR).map((s) => s.verb.id.replace("http://adlnet.gov/expapi/verbs/", ""));
    expect(verbs).toEqual(["passed", "failed", "answered", "passed", "progressed", "submitted"]);
  });

  it("carries the ledger chain hash + flow hash as auditable provenance", () => {
    const [s] = ledgerToXapi(record([{ kind: "compile_ok", t: 1000 }]), ACTOR);
    expect(s.context?.extensions?.[EXT_RECORD_HASH]).toBe("a".repeat(64));
    expect(s.context?.extensions?.[EXT_FLOW_HASH]).toBe("f".repeat(64));
    expect(s.actor).toEqual(ACTOR);
    expect(s.timestamp).toBe(new Date(1000).toISOString());
  });

  it("builds the activity id from the pack-qualified chapter id under the base IRI", () => {
    const rec = record([{ kind: "compile_ok", t: 1000 }]);
    const [s] = ledgerToXapi(rec, ACTOR);
    expect(s.object.id).toBe(DEFAULT_ACTIVITY_BASE + encodeURIComponent("rust-book@1.0.0:ch04-01-what-is-ownership"));
    expect(s.object.definition?.type).toContain("activities/lesson");
  });

  it("scores a quiz: 0..1 is scaled, larger is raw, a fraction is divided", () => {
    const scaled = eventToStatement({ kind: "quiz_graded", t: 1, detail: "0.9" }, record([]), ACTOR);
    expect(scaled.result?.score?.scaled).toBe(0.9);
    const raw = eventToStatement({ kind: "quiz_graded", t: 1, detail: "85" }, record([]), ACTOR);
    expect(raw.result?.score?.raw).toBe(85);
    const frac = eventToStatement({ kind: "quiz_graded", t: 1, detail: "3/5" }, record([]), ACTOR);
    expect(frac.result?.score?.scaled).toBeCloseTo(0.6);
  });

  it("puts a detour flow_step's JSON detail in an extension, parsed", () => {
    const s = eventToStatement(
      {
        kind: "flow_step",
        t: 1,
        detail: '{"step":"move_detour","via":"curated"}',
      },
      record([]),
      ACTOR,
    );
    expect(s.result?.extensions?.[EXT_EVENT_DETAIL]).toEqual({
      step: "move_detour",
      via: "curated",
    });
  });

  it("prefers an event's own chapterId over the record's", () => {
    const s = eventToStatement({ kind: "compile_ok", t: 1, chapterId: "other:ch01" }, record([]), ACTOR);
    expect(s.object.id).toBe(DEFAULT_ACTIVITY_BASE + "other%3Ach01");
  });

  it("is empty for a session that recorded nothing", () => {
    expect(ledgerToXapi(record([]), ACTOR)).toEqual([]);
  });
});

describe("noneProvider — the offline default has no identity and no egress", () => {
  it("resolves no actor and emits nothing without throwing", async () => {
    expect(noneProvider.actor()).toBeNull();
    await expect(noneProvider.emit([])).resolves.toBeUndefined();
  });

  it("neither the mapper nor the default provider contains network code", () => {
    for (const src of [xapiSource, providerSource]) {
      expect(src).not.toMatch(/\bfetch\b/);
      expect(src).not.toMatch(/XMLHttpRequest/);
      expect(src).not.toMatch(/navigator\.sendBeacon/);
      expect(src).not.toMatch(/WebSocket/);
    }
  });
});
