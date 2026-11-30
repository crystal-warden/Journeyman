import { describe, it, expect, beforeEach } from "vitest";
import { buildProgressBundle, serializeProgressBundle, importProgressBundle } from "./bundle";
import { appendSession, hashRecord, readForest, verifyForest, type SessionRecord } from "./chain";
import signedFixture from "./__fixtures__/signed_records.json";
import { saveFlowPosition, loadFlowPosition } from "../flows/flowProgress";
import { flushScope, readScope, recordScope } from "../safety/scopeTelemetry";
import { getChapterPacing, logReadingTime, reloadTimeSeries } from "../utils/timeSeriesPacing";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  } as Storage;
});

async function seed(n: number, base = 0) {
  for (let i = 0; i < n; i++) {
    await appendSession({
      started: base + i,
      ended: base + i + 1,
      chapterId: `ch${i}`,
      flowHash: "f",
      events: [],
    });
  }
}

const sessionCount = () => Object.values(readForest()).reduce((n, r) => n + r.length, 0);

describe("progress bundle", () => {
  it("round-trips: export, wipe, import restores the record and resume state", async () => {
    await seed(3);
    saveFlowPosition("lesson-a", { current: "step-2", visited: ["s1", "s2"], docHash: "d" });
    const json = serializeProgressBundle(await buildProgressBundle());

    store.clear(); // a fresh install
    expect(sessionCount()).toBe(0);

    const summary = await importProgressBundle(json);
    expect(summary.ok).toBe(true);
    expect(sessionCount()).toBe(3);
    expect(loadFlowPosition("lesson-a", "d")?.current).toBe("step-2");
  });

  it("merges two devices: distinct lineages union, sessions add up", async () => {
    // Device A exports.
    await seed(2, 0);
    const bundleA = serializeProgressBundle(await buildProgressBundle());
    const lineagesA = Object.keys(readForest()).length; // 1

    // Device B (fresh store ⇒ new lineageId) has its own sessions, then imports A.
    store.clear();
    await seed(3, 100);
    const summary = await importProgressBundle(bundleA);

    expect(summary.ok).toBe(true);
    expect(Object.keys(readForest()).length).toBe(lineagesA + 1); // both lineages
    expect(sessionCount()).toBe(5); // 3 local + 2 imported
    expect(summary.sessionsAdded).toBe(2);
  });

  it("is idempotent: importing the same bundle twice changes nothing the second time", async () => {
    await seed(2);
    const bundle = serializeProgressBundle(await buildProgressBundle());
    store.clear();
    await seed(1, 100);
    const first = await importProgressBundle(bundle);
    const second = await importProgressBundle(bundle);
    expect(first.sessionsAdded).toBe(2);
    expect(second.sessionsAdded).toBe(0);
    expect(sessionCount()).toBe(3);
  });

  it("rejects a tampered ledger and changes nothing", async () => {
    await seed(2);
    const bundle = await buildProgressBundle();
    const lineageId = Object.keys(bundle.lineages)[0];
    bundle.lineages[lineageId][0].ended = 99999; // break the chain (content ≠ hash)
    const json = serializeProgressBundle(bundle);

    store.clear();
    await seed(1, 100);
    const before = sessionCount();
    const summary = await importProgressBundle(json);

    expect(summary.ok).toBe(false);
    expect(summary.reason).toContain("failed verification");
    expect(sessionCount()).toBe(before); // untouched
  });

  it("rejects a lineage re-linked around a rewritten session: the chain holds, the device signature does not", async () => {
    const bundle = await buildProgressBundle();
    const forged = structuredClone(signedFixture.records as SessionRecord[]);
    forged[0].ended += 3_600_000;
    for (let i = 0; i < forged.length; i++) {
      if (i > 0) forged[i].prevHash = forged[i - 1].hash;
      forged[i].hash = await hashRecord(forged[i]);
    }
    bundle.lineages["5f1e2d3c4b5a69788796a5b4c3d2e1f0"] = forged;
    expect((await verifyForest(bundle.lineages))["5f1e2d3c4b5a69788796a5b4c3d2e1f0"].valid).toBe(true);

    const summary = await importProgressBundle(serializeProgressBundle(bundle));
    expect(summary.ok).toBe(false);
    expect(summary.reason).toContain("changed after its device signed it");
    expect(sessionCount()).toBe(0);
  });

  it("rejects a file that is not a bundle", async () => {
    const summary = await importProgressBundle('{"hello":"world"}');
    expect(summary.ok).toBe(false);
    expect(summary.reason).toContain("not a Journeyman progress bundle");
  });
});

describe("progress bundle and the in-memory stores", () => {
  const entry = (chapterId: string) => ({
    topicality: null,
    evasionHits: 0,
    redeemerHits: 0,
    wouldDecline: null,
    enforcedForeign: [],
    chapterId,
    text: "",
  });

  it("an import keeps a debounced store's unsaved changes", async () => {
    // Device A's scope log, exported.
    recordScope(entry("from-a"), 1);
    flushScope();
    const bundle = serializeProgressBundle(await buildProgressBundle());

    // This device has its own entry still in memory (the debounced write has not fired) when it imports.
    store.clear();
    recordScope(entry("local-unsaved"), 2);
    await importProgressBundle(bundle);

    const chapters = readScope().map((e) => e.chapterId);
    expect(chapters).toContain("local-unsaved");
    expect(chapters).toContain("from-a");
  });

  it("reading time read after an import includes both the import and the local history", async () => {
    logReadingTime("ch-imported", 60);
    const bundle = serializeProgressBundle(await buildProgressBundle());

    store.clear();
    reloadTimeSeries(); // a fresh install: nothing in memory either
    logReadingTime("ch-local", 30);
    await importProgressBundle(bundle);
    logReadingTime("ch-local", 30); // a later save must not write the pre-import state back

    expect(getChapterPacing("ch-imported").totalActiveSeconds).toBe(60);
    expect(getChapterPacing("ch-local").totalActiveSeconds).toBe(60);
  });
});
