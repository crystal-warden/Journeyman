import { describe, expect, it, beforeAll } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashRecord, type SessionRecord } from "../ledger/chain";
import { buildTranscript } from "../ledger/transcript";
import { checkPracticeRecord } from "./checkRecord";
import { embedRecord, extractEmbeddedRecord } from "./embed";
import { buildReport } from "./report";
import { buildRecordV2 } from "../ledger/recordV2";
import fixture from "../ledger/__fixtures__/signed_records.json";

/**
 * The standalone verifiers are built from checkRecord.ts, the module the app's "Verify a record" calls. These
 * tests build them as a receiver gets them and run the script against records signed by the shared test key
 * (ledger/__fixtures__), so the app, the page and the script cannot drift apart without a failure here.
 */
const APP = join(__dirname, "..", "..");
const DIST = join(APP, "dist-verifier");
const signed = fixture.records as SessionRecord[];
const record = () => buildTranscript(structuredClone(signed), new Date("2026-10-13T00:00:00Z"));

function runScript(transcript: unknown): { status: number | null; out: string } {
  const dir = mkdtempSync(join(tmpdir(), "jm-verify-"));
  const file = join(dir, "record.json");
  writeFileSync(file, typeof transcript === "string" ? transcript : JSON.stringify(transcript));
  const r = spawnSync(process.execPath, [join(DIST, "verify_practice_record.mjs"), file], { encoding: "utf8" });
  rmSync(dir, { recursive: true, force: true });
  return { status: r.status, out: r.stdout + r.stderr };
}

beforeAll(() => {
  execFileSync(process.execPath, [join(APP, "scripts", "build_verifier.mjs")], { cwd: APP, stdio: "pipe" });
}, 120_000);

describe("the standalone verifiers", () => {
  it("the script accepts a signed record, says who signed, and states what it does not prove", async () => {
    const { status, out } = runScript(record());
    expect(status).toBe(0);
    expect(out).toContain("Valid. 3 session(s)");
    expect(out).toContain((await checkPracticeRecord(JSON.stringify(record()))).verdict);
    expect(out).toContain("What this check does not establish:");
  });

  it("the script refuses a record whose signature was damaged, with the app's words", async () => {
    const t = record();
    const sig = t.records[2].deviceSig!;
    t.records[2].deviceSig = (sig[0] === "0" ? "1" : "0") + sig.slice(1);
    const { status, out } = runScript(t);
    expect(status).toBe(1);
    expect(out).toContain("Not valid: session 2 was changed after its device signed it");
  });

  it("the script refuses a record rewritten and re-hashed, which the chain alone would pass", async () => {
    const t = record();
    t.records[0].events[1].detail = "a test that was never run";
    for (let i = 0; i < t.records.length; i++) {
      if (i > 0) t.records[i].prevHash = t.records[i - 1].hash;
      t.records[i].hash = await hashRecord(t.records[i]);
    }
    t.summary.chainHead = t.records[t.records.length - 1].hash;
    const { status, out } = runScript(t);
    expect(status).toBe(1);
    expect(out).toContain("was changed after its device signed it");
  });

  it("the script refuses a record whose summary claims more hours than its sessions hold", () => {
    const t = record();
    t.summary.totalSeconds += 36_000;
    const { status, out } = runScript(t);
    expect(status).toBe(1);
    expect(out).toContain("summary totalSeconds does not follow from the records");
  });

  it("the script says plainly when a file is not a practice record", () => {
    expect(runScript({ format: "journeyman-progress-bundle" }).out).toContain("not a Journeyman practice record");
    expect(runScript("not json").status).toBe(1);
  });

  it("the page is one file that forbids every network request and carries no key or URL", () => {
    const html = readFileSync(join(DIST, "verify-practice-record.html"), "utf8");
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+href=/);
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
    expect(html).not.toContain(fixture.seed);
  });
});

describe("a view without the browser's cryptography", () => {
  it("says the record could not be checked here, instead of failing without a word", async () => {
    // `subtle` is inherited from Crypto.prototype: shadow it on the instance, then remove the shadow.
    Object.defineProperty(globalThis.crypto, "subtle", { value: undefined, configurable: true });
    try {
      const check = await checkPracticeRecord(JSON.stringify(record()));
      expect(check.valid).toBe(false);
      expect(check.verdict).toContain("could not be checked here");
    } finally {
      delete (globalThis.crypto as { subtle?: unknown }).subtle;
    }
    expect(globalThis.crypto.subtle).toBeDefined();
  });
});

describe("the readable report page", () => {
  const page = () => readFileSync(join(DIST, "verify-practice-record.html"), "utf8");

  it("carries the record inside it, and the script checks the page itself", async () => {
    const t = record();
    const { status, out } = runScript(embedRecord(page(), t));
    expect(status).toBe(0);
    expect(out).toContain((await checkPracticeRecord(JSON.stringify(t))).verdict);
    expect(extractEmbeddedRecord(embedRecord(page(), t))).toBe(JSON.stringify(t).replace(/</g, "\\u003c"));
  });

  it("a record cannot break out of the page: a '<' in its text never becomes markup", () => {
    const t = record();
    t.records[0].chapterId = "</script><script>alert(1)</script>";
    const html = embedRecord(page(), t);
    expect(html).not.toContain("<script>alert(1)");
    // The forged chapter id fails the chain, and the page still reads as one record.
    expect(JSON.parse(extractEmbeddedRecord(html)!).records[0].chapterId).toBe(t.records[0].chapterId);
  });

  it("an empty verifier page is not mistaken for a record", async () => {
    expect((await checkPracticeRecord(page())).verdict).toBe("That page carries no practice record.");
  });

  it("the report groups work by who saw it, in a reader's words", () => {
    const r = buildReport(record());
    expect(r.work.map((g) => g.title.split(":")[0])).toEqual(["Observed by Journeyman", "Reported by the interface"]);
    expect(r.work[0].items).toEqual([
      { label: "builds or test runs that failed", count: 1 },
      { label: "builds or test runs that passed", count: 2 },
    ]);
    expect(r.chapters.map((c) => c.id)).toEqual(["rust-book@0.9.0-alpha/ch01-03", "rust-book@0.9.0-alpha/ch01-04"]);
  });
});

describe("version 2 records in every verifier", () => {
  const LINEAGE = signed[0].lineageId!;
  const v2 = (leaveOut?: Set<string>) =>
    buildRecordV2(
      { [LINEAGE]: structuredClone(signed) },
      { leaveOut, countersignatures: [], now: new Date("2026-10-13T00:00:00Z") },
    );

  it("the script accepts a version 2 record and names how many sessions were left out", async () => {
    const { status, out } = runScript(await v2(new Set(["rust-book@0.9.0-alpha/ch01-03"])));
    expect(status).toBe(0);
    expect(out).toContain("Valid. 2 session(s) from 1 device(s)");
    expect(out).toContain("the learner left out 1 session(s)");
    expect(out).toContain("Sessions the learner left out are counted, not shown.");
  });

  it("the script refuses a version 2 record whose shared session was rewritten", async () => {
    const rec = await v2(new Set(["rust-book@0.9.0-alpha/ch01-03"]));
    rec.lineages[0].sessions[0].events[0].detail = "wrong";
    const { status, out } = runScript(rec);
    expect(status).toBe(1);
    expect(out).toContain("does not match its hash");
  });

  it("the report page carries a version 2 record and checks it", async () => {
    const page = readFileSync(join(DIST, "verify-practice-record.html"), "utf8");
    expect(runScript(embedRecord(page, await v2())).status).toBe(0);
    expect(buildReport(await v2()).devices).toHaveLength(1);
  });
});
