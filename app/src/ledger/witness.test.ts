import { describe, expect, it } from "vitest";
import type { SessionRecord } from "./chain";
import { verifyOpenBadgeCredential } from "../integration/openbadge";
import { buildSigningRequest, checkSigningRequest, importCountersignature, signRequest } from "./witness";
import fixture from "./__fixtures__/signed_records.json";

/**
 * The countersigning flow between a learner and a witness, end to end, on the shared signed fixture: the
 * learner's request, the witness's check and signature, the learner's import. Each forgery a party could try
 * is refused at the step where it would be caught.
 */
const records = fixture.records as SessionRecord[];
const LINEAGE = records[0].lineageId!;
const forest = () => ({ [LINEAGE]: structuredClone(records) });
const NOW = new Date("2026-10-13T12:00:00Z");
const witness = {
  name: "R. Okafor, instructor",
  statement: "I watched these sessions and they are the learner's own.",
  badge: true,
};

async function request(badgeFor?: string) {
  return buildSigningRequest(structuredClone(records), LINEAGE, badgeFor, NOW);
}

describe("countersigning, learner to witness and back", () => {
  it("a request the witness checks, signs with a badge, and the learner keeps", async () => {
    const req = await request("mailto:learner@example.com");
    const checked = await checkSigningRequest(JSON.stringify(req));
    expect(checked.ok).toBe(true);
    const file = await signRequest(checked.request!, witness, NOW);
    expect(file.countersignature.count).toBe(3);
    expect(file.countersignature.root).toBe(req.root);

    const badge = await verifyOpenBadgeCredential(file.openBadge!);
    expect(badge.valid).toBe(true);
    expect(badge.credential?.issuer.name).toBe(witness.name);
    expect(badge.credential?.credentialSubject.id).toBe("mailto:learner@example.com");

    const imported = await importCountersignature(JSON.stringify(file), forest());
    expect(imported.ok).toBe(true);
    expect(imported.message).toContain("R. Okafor, instructor countersigned 3 session(s)");
    expect(imported.openBadge).toBe(file.openBadge);
  });

  it("a badge names no one unless the learner said who it is for", async () => {
    const checked = await checkSigningRequest(JSON.stringify(await request()));
    const file = await signRequest(checked.request!, witness, NOW);
    expect((await verifyOpenBadgeCredential(file.openBadge!)).credential?.credentialSubject.id).toBeUndefined();
  });

  it("the witness's app refuses a request whose root is not its record's sessions", async () => {
    const req = await request();
    req.root = "0".repeat(64);
    const checked = await checkSigningRequest(JSON.stringify(req));
    expect(checked.ok).toBe(false);
    expect(checked.reason).toContain("root is not the root");
  });

  it("the witness's app refuses a request whose record was altered", async () => {
    const req = await request();
    req.record.summary.totalSeconds += 3600;
    expect((await checkSigningRequest(JSON.stringify(req))).reason).toContain("does not verify");
  });

  it("the learner's app refuses a countersignature over sessions that changed, and one from another record", async () => {
    const checked = await checkSigningRequest(JSON.stringify(await request()));
    const file = await signRequest(checked.request!, witness, NOW);
    const changed = forest();
    changed[LINEAGE][1].events[0].detail = "wrong";
    expect((await importCountersignature(JSON.stringify(file), changed)).message).toContain("does not verify");
    expect((await importCountersignature(JSON.stringify(file), {})).message).toContain("does not hold");
  });

  it("the learner's app refuses a countersignature whose statement was edited after signing", async () => {
    const checked = await checkSigningRequest(JSON.stringify(await request()));
    const file = await signRequest(checked.request!, witness, NOW);
    file.countersignature.statement = "Certified expert.";
    const result = await importCountersignature(JSON.stringify(file), forest());
    expect(result.ok).toBe(false);
    expect(result.message).toContain("signature does not verify");
  });

  it("a countersignature needs the witness's name and statement", async () => {
    const checked = await checkSigningRequest(JSON.stringify(await request()));
    await expect(signRequest(checked.request!, { ...witness, statement: " " }, NOW)).rejects.toThrow(
      "name and a statement",
    );
  });
});
