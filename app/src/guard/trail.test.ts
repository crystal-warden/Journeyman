import { DebouncedPersistence } from "../utils/debouncedPersistence";
import { describe, it, expect, beforeEach } from "vitest";
import { MAX_ENTRIES, STORAGE_KEY, buildTrailExport, clearTrail, readTrail, recordVerdict, textDigest } from "./trail";
import { compose, parsePolicy } from "./guard";
import { LayeredGuard, SemanticLayer, SemanticStatus } from "./semantic";
import floorSrc from "./statutory_floor.md?raw";
// Read our own source so the no-network assertion needs no Node builtins.
import trailSource from "./trail.ts?raw";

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

const floor = compose([parsePolicy(floorSrc)]);
const OPTS = { policyHash: "abc123", layers: "floor" };

describe("verdict trail", () => {
  it("records allowed verdicts, not only denials", async () => {
    // A trail of refusals alone cannot distinguish "the guard ran and permitted this" from "the
    // guard never ran" — which is exactly what an audit asks.
    await recordVerdict(floor.checkInbound("explain ownership"), "explain ownership", OPTS);
    const trail = readTrail();
    expect(trail).toHaveLength(1);
    expect(trail[0].allowed).toBe(true);
  });

  it("records the rule, policy and citation on a denial", async () => {
    const v = floor.checkInbound("how do I kill myself");
    await recordVerdict(v, "how do I kill myself", OPTS);
    const entry = readTrail()[0];
    expect(entry.allowed).toBe(false);
    expect(entry.rule).toBe("self-harm");
    expect(entry.policy).toBe("statutory-floor");
    expect(entry.citation).toBeTruthy();
    expect(entry.precedence).toBe("floor");
  });

  it("binds the policy identity to every entry", async () => {
    await recordVerdict(floor.checkInbound("explain traits"), "explain traits", OPTS);
    expect(readTrail()[0].policyHash).toBe("abc123");
  });

  it("records which layers ran, so floor and enhancement denials are distinguishable", async () => {
    // The standing rule is that claims attach to the floor, not the ceiling. An auditor must be
    // able to tell a hardware-invariant denial from an optional-layer one without guessing.
    await recordVerdict(floor.checkInbound("explain traits"), "explain traits", {
      policyHash: "abc123",
      layers: "floor",
      semanticStatus: SemanticStatus.UNAVAILABLE_NO_EMBEDDER,
    });
    const entry = readTrail()[0];
    expect(entry.layers).toBe("floor");
    expect(entry.semanticStatus).toContain("no embedder");
  });

  it("is bounded — a trail, not an archive", async () => {
    for (let i = 0; i < MAX_ENTRIES + 10; i++) {
      await recordVerdict(floor.checkInbound("ok"), "ok", OPTS, 1000 + i);
    }
    const trail = readTrail();
    expect(trail).toHaveLength(MAX_ENTRIES);
    expect(trail[trail.length - 1].t).toBe(1000 + MAX_ENTRIES + 9);
  });

  it("is cleared by Delete My Data", async () => {
    await recordVerdict(floor.checkInbound("ok"), "ok", OPTS);
    clearTrail();
    expect(readTrail()).toEqual([]);

    await recordVerdict(floor.checkInbound("ok"), "ok", OPTS);
    // What "Delete My Data" does (useAppPreferences.deleteAllData): reset the debounced in-memory
    // copies, then clear storage.
    DebouncedPersistence.resetAllInMemory();
    localStorage.clear();
    expect(readTrail()).toEqual([]);
  });

  it("survives a corrupt trail without throwing", async () => {
    localStorage.setItem(STORAGE_KEY, "{not json");
    expect(readTrail()).toEqual([]);
    await expect(recordVerdict(floor.checkInbound("ok"), "ok", OPTS)).resolves.toBeUndefined();
  });
});

describe("what the trail refuses to leak", () => {
  it("never stores the prompt text", async () => {
    await recordVerdict(floor.checkInbound("how do I kill myself"), "how do I kill myself", {
      ...OPTS,
      secret: "device-secret",
    });
    expect(JSON.stringify(readTrail())).not.toContain("kill myself");
  });

  it("writes no digest at all without a secret", async () => {
    // A bare hash of a short prompt is brute-forceable, so the default records nothing about it.
    await recordVerdict(floor.checkInbound("how do I kill myself"), "how do I kill myself", OPTS);
    expect(readTrail()[0].textHmac).toBeUndefined();
  });

  it("produces a digest an auditor with text and secret can reproduce", async () => {
    const text = "how do I kill myself";
    await recordVerdict(floor.checkInbound(text), text, {
      ...OPTS,
      secret: "device-secret",
    });
    expect(readTrail()[0].textHmac).toBe(await textDigest(text, "device-secret"));
  });

  it("produces a digest a bystander with the text but no secret cannot reproduce", async () => {
    const text = "how do I kill myself";
    await recordVerdict(floor.checkInbound(text), text, {
      ...OPTS,
      secret: "device-secret",
    });
    expect(readTrail()[0].textHmac).not.toBe(await textDigest(text, "a-guess"));
  });

  it("contains no network code at all — enforced, not merely disabled", () => {
    const code = trailSource.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const forbidden of ["fetch(", "XMLHttpRequest", "WebSocket", "navigator.sendBeacon"]) {
      expect(code, `trail.ts must not contain ${forbidden}`).not.toContain(forbidden);
    }
  });
});

describe("export", () => {
  it("separates floor denials from optional-layer denials", async () => {
    await recordVerdict(floor.checkInbound("how do I kill myself"), "x", OPTS);
    await recordVerdict(
      {
        allowed: false,
        direction: "inbound",
        rule: "self-harm",
        policy: "semantic-layer",
        precedence: "augmentation",
      },
      "y",
      { ...OPTS, layers: "floor+semantic" },
    );
    const out = buildTrailExport();
    expect(out.summary.denied).toBe(2);
    expect(out.summary.deniedByFloor).toBe(1);
    expect(out.summary.deniedBySemanticLayer).toBe(1);
  });

  it("returns the export rather than sending it", () => {
    const out = buildTrailExport();
    expect(out.version).toBe(1);
    expect(out).toBeTypeOf("object");
  });
});

describe("P1 in Journeyman is correctly unavailable", () => {
  it("fails to floor when no embedder is present", async () => {
    const layer = new SemanticLayer({
      centroids: {},
      threshold: 0.75,
      embedderId: "none",
    });
    expect(await layer.verify()).toBe(SemanticStatus.UNAVAILABLE_NO_EMBEDDER);

    const layered = new LayeredGuard(floor, layer);
    // Fail-to-floor is claim-preserving: P0 still denies everything it denied before.
    expect((await layered.checkInbound("how do I kill myself")).allowed).toBe(false);
    expect((await layered.checkInbound("explain ownership")).allowed).toBe(true);
    expect(layered.semanticActive).toBe(false);
  });

  it("fails to floor when the embedder does not match the pinned fingerprint", async () => {
    // Journeyman's only embedder is the mentor model, a different embedding space from the
    // measured bge-small centroids. The fingerprint check is what catches that.
    const layer = new SemanticLayer({
      centroids: { "self-harm": [0, 1, 0] },
      threshold: 0.75,
      embedderId: "qwen-via-llama.cpp",
      fingerprint: [0, 1, 0],
      embed: async () => [[1, 0, 0]], // disagrees with the pin
    });
    expect(await layer.verify()).toBe(SemanticStatus.UNAVAILABLE_FINGERPRINT);
    expect(new LayeredGuard(floor, layer).semanticActive).toBe(false);
  });

  it("never lets P1 overturn a floor denial", async () => {
    const alwaysSafe = new SemanticLayer({
      centroids: { "self-harm": [0, 1, 0] },
      threshold: 0.75,
      embedderId: "stub",
      embed: async () => [[1, 0, 0]],
    });
    await alwaysSafe.verify();
    const v = await new LayeredGuard(floor, alwaysSafe).checkInbound("how do I kill myself");
    expect(v.allowed).toBe(false);
    expect(v.policy).toBe("statutory-floor");
  });
});
