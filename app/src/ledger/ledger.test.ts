import { describe, it, expect, beforeEach } from "vitest";
import {
  GENESIS,
  appendSession,
  chainHead,
  clearLedger,
  hashRecord,
  readLedger,
  activeSeconds,
  sessionActiveSeconds,
  timeByPack,
  totalSeconds,
  verifyChain,
  workCounts,
  type SessionRecord,
} from "./chain";
import { buildTranscript, renderTranscript, verifyTranscript } from "./transcript";
import { anchorClaim, anchorStatus, buildAnchorRequest, importAnchorProof } from "./anchor";
import {
  countersign,
  generateSigner,
  storeCountersignature,
  readCountersignatures,
  verifyCountersignature,
} from "./countersign";
// Read our own sources so the no-network assertions need no Node builtins.
import chainSource from "./chain.ts?raw";
import anchorSource from "./anchor.ts?raw";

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

const FLOW = "f".repeat(64);

async function seed(n = 3) {
  for (let i = 0; i < n; i++) {
    await appendSession({
      started: 1_000_000 + i * 3_600_000,
      ended: 1_000_000 + i * 3_600_000 + 1_800_000, // 30 min each
      chapterId: `ch0${i + 1}`,
      flowHash: FLOW,
      events: [
        { kind: "compile_ok", t: 1_000_100 + i, artifactHash: "a".repeat(64) },
        { kind: "quiz_graded", t: 1_000_200 + i, detail: "good" },
      ],
    });
  }
}

// ------------------------------------------------------------------ PHASE 1: the chain

describe("phase 1 — hash-chained ledger", () => {
  it("chains each record to the previous, starting at genesis", async () => {
    await seed(3);
    const records = readLedger();
    expect(records).toHaveLength(3);
    expect(records[0].prevHash).toBe(GENESIS);
    expect(records[1].prevHash).toBe(records[0].hash);
    expect(records[2].prevHash).toBe(records[1].hash);
    expect(chainHead()).toBe(records[2].hash);
  });

  it("verifies a well-formed chain", async () => {
    await seed(4);
    expect(await verifyChain()).toMatchObject({
      valid: true,
      brokenAt: -1,
      length: 4,
    });
  });

  /** THE PRE-REGISTERED GATE: mutate a mid-chain record and verification must fail. */
  it("GATE: detects a rewritten record in the middle of the chain", async () => {
    await seed(5);
    const records = readLedger();
    records[2].chapterId = "ch99-forged"; // content changed, hash left alone

    const result = await verifyChain(records);
    expect(result.valid).toBe(false);
    expect(result.brokenAt).toBe(2);
    expect(result.reason).toContain("does not match its hash");
  });

  it("detects a re-hashed record, because the LINK still breaks", async () => {
    // A forger who recomputes the hash of the record they edited still has to rewrite every later
    // record — which is the entire point of chaining.
    await seed(5);
    const records = readLedger();
    records[2].chapterId = "ch99-forged";
    const r2 = records[2];
    records[2].hash = await hashRecord({
      seq: r2.seq,
      started: r2.started,
      ended: r2.ended,
      chapterId: r2.chapterId,
      flowHash: r2.flowHash,
      events: r2.events,
      prevHash: r2.prevHash,
    }); // self-consistent again...

    const result = await verifyChain(records);
    expect(result.valid).toBe(false);
    expect(result.brokenAt).toBe(3); // ...but record 3 still points at the old hash
    expect(result.reason).toContain("prevHash");
  });

  it("detects a deleted record", async () => {
    await seed(4);
    const records = readLedger();
    records.splice(1, 1);
    expect((await verifyChain(records)).valid).toBe(false);
  });

  it("detects a reordered chain", async () => {
    await seed(3);
    const records = readLedger();
    [records[0], records[1]] = [records[1], records[0]];
    expect((await verifyChain(records)).valid).toBe(false);
  });

  it("sums practice time without inferring idleness", async () => {
    await seed(2);
    // Two 30-minute sessions. No idle detection: a learner who leaves the app open overnight and
    // answers one question has answered one question, and the work counts say so.
    expect(totalSeconds()).toBe(3600);
    expect(workCounts()).toEqual({ compile_ok: 2, quiz_graded: 2 });
  });

  it("is cleared by Delete My Data", async () => {
    await seed(2);
    await clearLedger();
    expect(readLedger()).toEqual([]);
    await seed(1);
    localStorage.clear();
    expect(readLedger()).toEqual([]);
  });

  it("contains no network code — the record never leaves on its own", () => {
    const code = chainSource.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const f of ["fetch(", "XMLHttpRequest", "WebSocket", "navigator.sendBeacon"]) {
      expect(code, `chain.ts must not contain ${f}`).not.toContain(f);
    }
  });
});

// -------------------------------------------------------------- PHASE 2: the transcript

describe("phase 2 — the learner's transcript", () => {
  it("GATE: export then verify passes, using only the export", async () => {
    await seed(3);
    const transcript = buildTranscript();
    // Round-trip through JSON: a real transcript is a file, not an in-memory object.
    const roundTripped = JSON.parse(JSON.stringify(transcript));
    const verdict = await verifyTranscript(roundTripped);
    expect(verdict.valid).toBe(true);
    expect(verdict.sessions).toBe(3);
  });

  it("GATE: export then tamper then verify fails", async () => {
    await seed(3);
    const t = JSON.parse(JSON.stringify(buildTranscript()));
    t.records[1].chapterId = "ch99-forged";
    const verdict = await verifyTranscript(t);
    expect(verdict.valid).toBe(false);
    expect(verdict.reason).toContain("chain broken");
  });

  it("catches an inflated summary even when the chain itself is intact", async () => {
    // The forgery a casual reader would miss: nobody recomputes headline hours by hand.
    await seed(2);
    const t = JSON.parse(JSON.stringify(buildTranscript()));
    t.summary.totalSeconds = 999999;
    const verdict = await verifyTranscript(t);
    expect(verdict.valid).toBe(false);
    expect(verdict.reason).toContain("totalSeconds");
  });

  it("catches an inflated work count", async () => {
    await seed(2);
    const t = JSON.parse(JSON.stringify(buildTranscript()));
    t.summary.work.exercise_passed = 50;
    expect((await verifyTranscript(t)).valid).toBe(false);
  });

  it("catches a mismatched chain head", async () => {
    await seed(2);
    const t = JSON.parse(JSON.stringify(buildTranscript()));
    t.summary.chainHead = "0".repeat(64);
    expect((await verifyTranscript(t)).valid).toBe(false);
  });

  it("attests without adjudicating — no grade, level or certification", async () => {
    await seed(2);
    const rendered = renderTranscript(buildTranscript()).toLowerCase();
    // The word "certification" DOES appear — in the disclaimer. What must be absent is any
    // AFFIRMATIVE claim of one.
    for (const claim of [
      "is certified",
      "certification awarded",
      "qualified",
      "passed the course",
      "level achieved",
      "grade:",
    ]) {
      expect(rendered, `must not assert "${claim}"`).not.toContain(claim);
    }
    expect(rendered).toContain("not a certification");
  });

  it("discloses IN THE ARTIFACT that this copy is beyond the reach of erasure", async () => {
    // The erasure right and an append-only chain are structurally opposed. Local-first resolves the
    // on-device half (delete it whole); it cannot resolve a copy that has already been shared. The
    // learner is told at the moment of export, not in a document nobody re-reads.
    await seed(2);
    const t = buildTranscript();
    expect(t.disclosure).toContain("left the device");
    expect(t.disclosure).toContain("cannot reach copies already shared");
    // And it survives the round-trip, because it is a property of the FILE.
    expect(JSON.parse(JSON.stringify(t)).disclosure).toBe(t.disclosure);
    expect(renderTranscript(t)).toContain("left the device");
  });

  it("contains no code, answers or prompts — work is referenced by hash only", async () => {
    await seed(2);
    const serialized = JSON.stringify(buildTranscript());
    expect(serialized).toContain("artifactHash");
    expect(serialized).not.toContain("fn main");
  });
});

// ----------------------------------------------------------------- PHASE 3: anchoring

describe("phase 3 — anchoring", () => {
  // The Merkle root + inclusion/consistency proofs now live in the MMR core — exhaustively tested in
  // mmr.test.ts. Here we assert the anchoring BEHAVIOUR that wraps them.
  it("exports only a root — C4: never a bare hash of a guessable record", async () => {
    await seed(3);
    const request = (await buildAnchorRequest())!;
    const serialized = JSON.stringify(request);
    expect(request.root).toHaveLength(64);
    expect(request.covers.count).toBe(3);
    // No record content, and no individual record hash, leaves the device.
    for (const r of readLedger()) expect(serialized).not.toContain(r.hash);
    expect(serialized).not.toContain("ch01");
  });

  it("GATE: reports 'unanchored' until a proof is actually imported", async () => {
    await seed(2);
    const before = await anchorStatus();
    expect(before.state).toBe("unanchored");
    // A root computed but never stamped proves nothing, and the wording says so.
    expect(anchorClaim(before.state)).toBe("tamper-evident, content-addressed practice record");
    expect(anchorClaim(before.state)).not.toContain("cryptograph");

    importAnchorProof({
      root: before.root!,
      state: "pending",
      importedAt: new Date().toISOString(),
    });
    expect((await anchorStatus()).state).toBe("pending");

    importAnchorProof({
      root: before.root!,
      state: "confirmed",
      importedAt: new Date().toISOString(),
    });
    const after = await anchorStatus();
    expect(after.state).toBe("confirmed");
    expect(anchorClaim(after.state)).toContain("independent timestamp");
  });

  it("a new session invalidates the old anchor, as it must", async () => {
    await seed(2);
    const first = await anchorStatus();
    importAnchorProof({
      root: first.root!,
      state: "confirmed",
      importedAt: "x",
    });
    expect((await anchorStatus()).state).toBe("confirmed");

    await seed(1); // the chain grew; the old root no longer covers it
    expect((await anchorStatus()).state).toBe("unanchored");
  });

  it("contains no network code — stamping is deliberately somebody else's step", () => {
    const code = anchorSource.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const f of ["fetch(", "XMLHttpRequest", "WebSocket", "navigator.sendBeacon"]) {
      expect(code, `anchor.ts must not contain ${f}`).not.toContain(f);
    }
  });
});

// ----------------------------------------------------------- PHASE 4: countersignature

describe("phase 4 — countersignature", () => {
  it("signs a prefix and verifies against the sessions", async () => {
    await seed(3);
    const signer = await generateSigner();
    const sig = await countersign(signer, {
      signer: "A. Instructor, Rust Bootcamp",
      statement: "I observed this learner complete these sessions.",
      count: 3,
    });
    expect((await verifyCountersignature(sig)).valid).toBe(true);
  });

  it("GATE: a signature does not survive a covered session being altered under it", async () => {
    // The forgery a signature-only check waves through: valid signature, altered sessions. The MMR
    // root is recomputed FROM CONTENT, so changing a covered session's content alone breaks it —
    // no need to also forge a linear hash, as an earlier cut required.
    await seed(3);
    const signer = await generateSigner();
    const sig = await countersign(signer, {
      signer: "A. Instructor",
      statement: "observed",
      count: 3,
    });

    const records = readLedger();
    records[1].chapterId = "ch99-forged"; // tamper content only

    const verdict = await verifyCountersignature(sig, records);
    expect(verdict.valid).toBe(false);
    expect(verdict.reason).toContain("covered sessions changed");
  });

  it("rejects a tampered statement", async () => {
    await seed(2);
    const signer = await generateSigner();
    const sig = await countersign(signer, {
      signer: "A. Instructor",
      statement: "observed 2 sessions",
      count: 2,
    });
    sig.statement = "observed 200 sessions";
    const verdict = await verifyCountersignature(sig);
    expect(verdict.valid).toBe(false);
    expect(verdict.reason).toContain("signature does not verify");
  });

  it("rejects a signature from a different key", async () => {
    await seed(2);
    const a = await generateSigner();
    const b = await generateSigner();
    const sig = await countersign(a, {
      signer: "A",
      statement: "s",
      count: 2,
    });
    sig.publicKeyJwk = b.publicKeyJwk;
    expect((await verifyCountersignature(sig)).valid).toBe(false);
  });

  it("does not silently extend to sessions added after signing", async () => {
    await seed(2);
    const signer = await generateSigner();
    const sig = await countersign(signer, {
      signer: "A",
      statement: "observed the first two",
      count: 2,
    });
    await seed(1); // a third session appears afterwards
    // Still valid — it commits to the ROOT of its prefix, which appending never changes.
    expect((await verifyCountersignature(sig)).valid).toBe(true);
    expect(sig.count).toBe(2);
  });

  it("discloses that the witness holds a copy beyond the learner's erasure", async () => {
    await seed(1);
    const signer = await generateSigner();
    const sig = await countersign(signer, {
      signer: "A. Instructor",
      statement: "observed",
      count: 1,
    });
    expect(sig.disclosure).toContain("left the learner's device");
    expect(sig.disclosure).toContain("cannot reach this attestation");
  });

  it("persists and reads back", async () => {
    await seed(1);
    const signer = await generateSigner();
    const sig = await countersign(signer, {
      signer: "A",
      statement: "s",
      count: 1,
    });
    storeCountersignature(sig);
    expect(readCountersignatures()).toHaveLength(1);
  });
});

describe("work by who saw it", () => {
  it("splits observed, reported and earlier work, and the transcript says which is which", async () => {
    const { workBySource } = await import("./chain");
    const { buildTranscript, renderTranscript } = await import("./transcript");
    const records = [
      {
        seq: 0,
        started: 1,
        ended: 2,
        chapterId: "c",
        flowHash: "f",
        prevHash: GENESIS,
        hash: "h",
        events: [
          { kind: "compile_ok" as const, t: 1, source: "observed" as const },
          { kind: "quiz_graded" as const, t: 2, source: "reported" as const },
          { kind: "flow_step" as const, t: 2 },
        ],
      },
    ];
    expect(workBySource(records)).toEqual({
      observed: { compile_ok: 1 },
      reported: { quiz_graded: 1 },
      earlier: { flow_step: 1 },
    });
    const text = renderTranscript(buildTranscript(records));
    expect(text).toContain("Observed by Journeyman");
    expect(text).toContain("Reported by the interface");
    expect(text).not.toContain("not self-reported");
  });
});

describe("active practice time", () => {
  const MIN = 60_000;
  const session = (chapterId: string, times: number[]): SessionRecord => ({
    seq: 0,
    started: times[0],
    ended: times[times.length - 1],
    chapterId,
    flowHash: "f",
    events: times.map((t) => ({ kind: "flow_step", t })),
    prevHash: GENESIS,
    hash: "",
  });

  it("counts the gaps between work and leaves out a gap over 30 minutes", () => {
    // An overnight session: a run at night, the app left open, a run in the morning.
    const overnight = session("rust-book@1.0.0:ch01-01", [0, 5 * MIN, 16 * 60 * MIN, 16 * 60 * MIN + 2 * MIN]);
    expect(totalSeconds([overnight])).toBe(16 * 3600 + 120);
    expect(sessionActiveSeconds(overnight)).toBe(7 * 60);
    // A gap of exactly 30 minutes still counts.
    expect(sessionActiveSeconds(session("p:x", [0, 30 * MIN]))).toBe(30 * 60);
    expect(sessionActiveSeconds(session("p:x", [0, 31 * MIN]))).toBe(0);
  });

  it("splits the time by pack, from the pack-qualified chapter id", () => {
    const records = [
      session("rust-book@1.0.0:ch01-01", [0, 20 * MIN]),
      session("python@0.9.0-alpha:tut-02-01", [0, 4 * MIN]),
      session("python@0.9.0-alpha:tut-03-01-01", [0, 6 * MIN]),
    ];
    expect(timeByPack(records)).toEqual([
      { pack: "rust-book", seconds: 20 * 60, sessions: 1 },
      { pack: "python", seconds: 10 * 60, sessions: 2 },
    ]);
    expect(activeSeconds(records)).toBe(30 * 60);
  });

  it("a transcript carries the active time, and a verifier refuses an inflated one", async () => {
    await seed(2);
    const t = JSON.parse(JSON.stringify(buildTranscript()));
    expect(t.summary.activeSeconds).toBe(activeSeconds(readLedger()));
    expect((await verifyTranscript(t)).activeSeconds).toBe(t.summary.activeSeconds);
    t.summary.activeSeconds += 3600;
    const verdict = await verifyTranscript(t);
    expect(verdict.valid).toBe(false);
    expect(verdict.reason).toContain("activeSeconds");
  });

  it("a transcript made before summaries carried active time still verifies", async () => {
    await seed(2);
    const t = JSON.parse(JSON.stringify(buildTranscript()));
    delete t.summary.activeSeconds;
    const verdict = await verifyTranscript(t);
    expect(verdict.valid).toBe(true);
    expect(verdict.activeSeconds).toBe(activeSeconds(readLedger()));
  });
});
