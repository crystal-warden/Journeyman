import { describe, expect, it } from "vitest";
import { GENESIS, hashRecord, computeContentId, type SessionRecord, type Forest } from "./chain";
import { countersign, generateSigner } from "./countersign";
import { buildRecordV2, verifyRecordV2, type RecordV2 } from "./recordV2";
import fixture from "./__fixtures__/signed_records.json";

/**
 * The version 2 practice record on two devices: the shared signed fixture (three sessions) and a second
 * lineage built here. Each test is one thing a reader relies on, or one forgery the format must refuse.
 */
const signed = fixture.records as SessionRecord[];
const LAPTOP = signed[0].lineageId!;
const PHONE = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const NOW = new Date("2026-10-13T12:00:00Z");

async function lineage(id: string, chapters: string[]): Promise<SessionRecord[]> {
  const out: SessionRecord[] = [];
  let prev = GENESIS;
  for (const [i, chapterId] of chapters.entries()) {
    const body = {
      seq: i,
      started: 1760100000000 + i * 600000,
      ended: 1760100000000 + i * 600000 + 300000,
      chapterId,
      flowHash: "e".repeat(64),
      events: [
        { kind: "compile_ok" as const, t: 1760100000000 + i * 600000, detail: "test", source: "observed" as const },
      ],
      prevHash: prev,
    };
    const hash = await hashRecord(body);
    const rec: SessionRecord = { ...body, hash, lineageId: id };
    rec.contentId = await computeContentId(rec);
    out.push(rec);
    prev = hash;
  }
  return out;
}

async function forest(): Promise<Forest> {
  return {
    [LAPTOP]: structuredClone(signed),
    [PHONE]: await lineage(PHONE, ["python@0.9/tut-02-01", "python@0.9/tut-03-02"]),
  };
}

async function prefixCountersignature(f: Forest, count: number) {
  return countersign(await generateSigner(), {
    signer: "R. Okafor",
    statement: "I watched these sessions.",
    count,
    lineageId: LAPTOP,
    records: f[LAPTOP],
    now: NOW,
  });
}

describe("practice record version 2", () => {
  it("carries every device, and verifies from the file alone", async () => {
    const rec = await buildRecordV2(await forest(), { countersignatures: [], now: NOW });
    const v = await verifyRecordV2(JSON.parse(JSON.stringify(rec)));
    expect(v.valid).toBe(true);
    expect(v.sessions).toBe(5);
    expect(v.lineages.map((l) => [l.shared, l.total])).toEqual([
      [3, 3],
      [2, 2],
    ]);
    expect(v.lineages.find((l) => l.lineageId === LAPTOP)!.signatures).toMatchObject({
      signed: 2,
      valid: 2,
      unsigned: 1,
    });
  });

  it("carries a countersignature made before the device's record grew, and it still verifies", async () => {
    const f = await forest();
    const cs = await prefixCountersignature(f, 2);
    const rec = await buildRecordV2(f, { countersignatures: [cs], now: NOW });
    expect(rec.attestations.consistency[cs.signature]).toBeDefined();
    const v = await verifyRecordV2(rec);
    expect(v.valid).toBe(true);
    expect(v.countersignatures).toEqual([
      expect.objectContaining({ signer: "R. Okafor", count: 2, lineageId: LAPTOP }),
    ]);
  });

  it("shares part of the record: what is shown verifies, and the reader learns how many sessions were left out", async () => {
    const f = await forest();
    const cs = await prefixCountersignature(f, 3);
    const rec = await buildRecordV2(f, {
      leaveOut: new Set(["rust-book@0.9.0-alpha/ch01-03"]),
      countersignatures: [cs],
      now: NOW,
    });
    expect(rec.partial).toEqual({ sessionsLeftOut: 1 });
    expect(rec.lineages[0].sessions.map((s) => s.chapterId)).not.toContain("rust-book@0.9.0-alpha/ch01-03");
    const v = await verifyRecordV2(rec);
    expect(v.valid).toBe(true);
    expect(v.sessions).toBe(4);
    expect(v.sessionsLeftOut).toBe(1);
    // The witness vouched for all three sessions; the record shows two, and the countersignature still holds.
    expect(v.countersignatures).toHaveLength(1);
  });

  it("drops a countersignature that no longer matches the device's sessions", async () => {
    const f = await forest();
    const cs = await prefixCountersignature(f, 3);
    f[LAPTOP][2].events[0].detail = "rewritten";
    // The local record is now broken too, so only build what is buildable: the countersignature does not travel.
    const rec = await buildRecordV2({ [PHONE]: f[PHONE], [LAPTOP]: f[LAPTOP] }, { countersignatures: [cs], now: NOW });
    expect(rec.attestations.countersignatures).toHaveLength(0);
  });
});

describe("forgeries a version 2 record refuses", () => {
  async function partial(): Promise<RecordV2> {
    const f = await forest();
    return buildRecordV2(f, {
      leaveOut: new Set(["rust-book@0.9.0-alpha/ch01-03"]),
      countersignatures: [await prefixCountersignature(f, 2)],
      now: NOW,
    });
  }

  it("a shared session edited after the fact", async () => {
    const rec = await partial();
    rec.lineages[0].sessions[0].events[0].detail = "wrong";
    expect((await verifyRecordV2(rec)).reason).toContain("does not match its hash");
  });

  it("a shared session edited and re-hashed, which no chain link would catch in a partial record", async () => {
    const rec = await partial();
    const s = rec.lineages[0].sessions[0];
    s.events[0].detail = "wrong";
    s.hash = await hashRecord(s);
    const v = await verifyRecordV2(rec);
    expect(v.valid).toBe(false);
    expect(v.reason).toMatch(/not part of the record|changed after its device signed it/);
  });

  it("a session added that the root never committed to", async () => {
    const rec = await partial();
    const extra = structuredClone(rec.lineages[1].sessions[0]);
    rec.lineages[1].sessions.push({ ...extra, seq: 1, started: extra.started + 1 });
    rec.lineages[1].sessions[2] = { ...rec.lineages[1].sessions[2] };
    expect((await verifyRecordV2(rec)).valid).toBe(false);
  });

  it("a record that hides how much was left out", async () => {
    const rec = await partial();
    delete rec.partial;
    expect((await verifyRecordV2(rec)).reason).toContain("misstates how many sessions were left out");
  });

  it("a countersignature whose statement was edited, or whose proof was removed", async () => {
    const edited = await partial();
    edited.attestations.countersignatures[0].statement = "Certified expert.";
    expect((await verifyRecordV2(edited)).reason).toContain("was changed after signing");

    const unproven = await partial();
    unproven.attestations.consistency = {};
    expect((await verifyRecordV2(unproven)).reason).toContain("cannot be shown to cover");
  });

  it("a summary that claims more than the sessions shown", async () => {
    const rec = await partial();
    rec.summary.totalSeconds += 3600;
    expect((await verifyRecordV2(rec)).reason).toContain("summary totalSeconds");
  });
});

describe("competencies in a version 2 record", () => {
  it("copies the pack's words for each shared chapter of that pack and release, and nothing else", async () => {
    const { parseCompetencyMap } = await import("../content/competencies");
    const { buildReport } = await import("../verifier/report");
    const map = await parseCompetencyMap(
      JSON.stringify({
        format: "journeyman-competencies/1",
        chapters: {
          "ch01-03": "A crate that builds and runs.",
          "ch01-04": "Tests run and pass.",
          "ch09-01": "Never shared.",
        },
      }),
      "rust-book",
      "0.9.0-alpha+20261013.abc",
    );
    const f = await forest();
    const rec = await buildRecordV2(f, {
      leaveOut: new Set(["rust-book@0.9.0-alpha/ch01-03"]),
      competencies: map,
      countersignatures: [],
      now: NOW,
    });
    // The fixture's chapter ids use "/" before the chapter, so no entry matches "rust-book@0.9.0-alpha:".
    expect(rec.competencies).toEqual({});

    const qualified = await forest();
    for (const r of qualified[LAPTOP]) r.chapterId = r.chapterId.replace("0.9.0-alpha/", "0.9.0-alpha:");
    // Re-sign is impossible here, so check the copy itself rather than verification.
    const rec2 = await buildRecordV2(
      { [LAPTOP]: qualified[LAPTOP] },
      { competencies: map, countersignatures: [], now: NOW },
    );
    expect(rec2.competencies).toEqual({
      "rust-book@0.9.0-alpha:ch01-03": {
        pack: { id: "rust-book", version: "0.9.0-alpha", contentHash: map!.contentHash },
        text: "A crate that builds and runs.",
      },
      "rust-book@0.9.0-alpha:ch01-04": {
        pack: { id: "rust-book", version: "0.9.0-alpha", contentHash: map!.contentHash },
        text: "Tests run and pass.",
      },
    });
    const report = buildReport(rec2);
    expect(report.chapters.map((c) => c.shows)).toEqual(["A crate that builds and runs.", "Tests run and pass."]);
    expect(report.chapterNote).toContain("content pack's own description (rust-book 0.9.0-alpha)");
    expect(rec.competencies).toEqual({});
  });

  it("a malformed map is dropped, never half-used", async () => {
    const { parseCompetencyMap } = await import("../content/competencies");
    expect(await parseCompetencyMap("{not json", "p", "1.0.0")).toBeNull();
    expect(await parseCompetencyMap(JSON.stringify({ chapters: {} }), "p", "1.0.0")).toBeNull();
  });
});
