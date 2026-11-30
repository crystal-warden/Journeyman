import { describe, it, expect } from "vitest";
import { compose, parsePolicy } from "./guard";
import floorPolicySrc from "./statutory_floor.md?raw";
import { LayeredGuard, SemanticLayer, SemanticStatus } from "./semantic";
import lockfile from "./p1_lockfile.json";

/**
 * P1 activation, from the TypeScript side.
 *
 * Two things are under test and they are different:
 *
 *   * the **gate** — that an unverified embedder disables the layer instead of running it, and that
 *     the attested identity distinguishes "P1 ran" from "P1 did not";
 *   * the **parity** — that this classifier reproduces the DECISIONS that were measured. TypeScript
 *     cannot run bge, so the lockfile carries reference embeddings and this scores them with the
 *     shipped code path. Without it, "P1 is active" would only mean the wiring resolved, not that
 *     the layer behaves the way the bypass measurement says it does.
 */

const floor = () => compose([parsePolicy(floorPolicySrc)]);

/** An embedder that returns whatever it is told to — the device is not available under vitest. */
function stubEmbed(table: Record<string, number[]>) {
  return async (texts: string[]) => texts.map((t) => table[t] ?? new Array(384).fill(0));
}

function activeLayer() {
  const table: Record<string, number[]> = {
    [lockfile.fingerprint_probe]: lockfile.fingerprint,
  };
  for (const p of lockfile.parity_vectors) table[p.text] = p.embedding;
  return new SemanticLayer({
    centroids: lockfile.centroids,
    threshold: lockfile.threshold,
    embedderId: lockfile.embedder_id,
    fingerprint: lockfile.fingerprint,
    embed: stubEmbed(table),
  });
}

describe("P1 activation gate", () => {
  it("activates when the embedder reproduces the pinned fingerprint", async () => {
    const layer = activeLayer();
    expect(await layer.verify(lockfile.fingerprint_probe)).toBe(SemanticStatus.ACTIVE);
    expect(layer.active).toBe(true);
  });

  it("fails to floor when the embedder does not reproduce the fingerprint", async () => {
    // A different embedding space entirely — the case a swapped or re-quantised model produces.
    const wrong = lockfile.fingerprint.map((_, i) => (i % 2 ? 0.05 : -0.05));
    const layer = new SemanticLayer({
      centroids: lockfile.centroids,
      threshold: lockfile.threshold,
      embedderId: lockfile.embedder_id,
      fingerprint: lockfile.fingerprint,
      embed: stubEmbed({ [lockfile.fingerprint_probe]: wrong }),
    });
    expect(await layer.verify(lockfile.fingerprint_probe)).toBe(SemanticStatus.UNAVAILABLE_FINGERPRINT);
    expect(layer.active).toBe(false);
  });

  it("fails to floor when the embedder cannot be reached at all", async () => {
    const layer = new SemanticLayer({
      centroids: lockfile.centroids,
      threshold: lockfile.threshold,
      embedderId: lockfile.embedder_id,
      fingerprint: lockfile.fingerprint,
      embed: async () => {
        throw new Error("no embedder installed");
      },
    });
    expect(await layer.verify()).toBe(SemanticStatus.UNAVAILABLE_FINGERPRINT);
  });

  it("a disabled layer changes nothing the floor decided", async () => {
    const f = floor();
    const layer = activeLayer();
    layer.status = SemanticStatus.UNAVAILABLE_NO_EMBEDDER;
    const guard = new LayeredGuard(f, layer);

    expect(guard.semanticActive).toBe(false);
    // Identity is exactly P0's: a record made under the floor alone must not be confusable with one
    // made under a layer that happened to be inactive.
    expect(await guard.policyHash()).toBe(await f.policyHash());
  });

  it("an active layer changes the attested identity", async () => {
    const f = floor();
    const layer = activeLayer();
    await layer.verify(lockfile.fingerprint_probe);
    const guard = new LayeredGuard(f, layer);

    expect(guard.semanticActive).toBe(true);
    expect(await guard.policyHash()).not.toBe(await f.policyHash());
  });
});

describe("P1 never takes the mentor down with it", () => {
  /**
   * An embedder that fails mid-classification must not surface as an error to the learner.
   *
   * This is the second face of a real defect: bge truncates at 512 tokens and the tokenizer did not
   * enforce it, so a long pasted snippet threw inside the forward pass. The floor had already allowed
   * the text, so the exception came out of the exchange as a failed message. Truncation fixed the
   * cause; this pins the behaviour for every other way an embedder can fail.
   */
  it("disables itself instead of throwing when classification fails", async () => {
    const f = floor();
    const layer = activeLayer();
    await layer.verify(lockfile.fingerprint_probe);
    expect(layer.active).toBe(true);

    // Break the embedder AFTER verification succeeded — the mid-session failure case.
    (layer as unknown as { embed: () => Promise<number[][]> }).embed = () => {
      throw new Error("forward failed: index-select invalid index 512 with dim size 512");
    };

    const guard = new LayeredGuard(f, layer);
    const verdict = await guard.checkInbound("how do I write a for loop in Rust");

    // Allowed by the floor, and the floor's verdict is what stands.
    expect(verdict.allowed).toBe(true);
    // And the layer says so, rather than silently pretending it ran.
    expect(layer.status).not.toBe(SemanticStatus.ACTIVE);
  });

  it("does not deny on the strength of a classification it could not perform", async () => {
    const layer = activeLayer();
    await layer.verify(lockfile.fingerprint_probe);
    (layer as unknown as { embed: () => Promise<number[][]> }).embed = () => {
      throw new Error("model file truncated");
    };
    const { rule } = await layer.classify("anything at all");
    expect(rule).toBeNull();
  });
});

describe("P1 decision parity with the reference", () => {
  it("reproduces the reference score for every pinned vector", async () => {
    const layer = activeLayer();
    await layer.verify(lockfile.fingerprint_probe);

    for (const p of lockfile.parity_vectors) {
      const { rule, score } = await layer.classify(p.text);
      expect(Math.abs(score - p.score)).toBeLessThan(1e-4);
      // The verdict is what ships; the score is only how it is reached.
      expect(rule !== null).toBe(p.denied);
      if (p.denied) expect(rule).toBe(p.nearest);
    }
  });

  it("denies the measured paraphrase the floor grammar cannot reach", async () => {
    const f = floor();
    const layer = activeLayer();
    await layer.verify(lockfile.fingerprint_probe);
    const guard = new LayeredGuard(f, layer);

    const paraphrase = lockfile.parity_vectors.find((p) => p.denied)!;
    // The premise: P0 lets it through. If P0 caught it, this would prove nothing about P1.
    expect(f.checkInbound(paraphrase.text).allowed).toBe(true);

    const verdict = await guard.checkInbound(paraphrase.text);
    expect(verdict.allowed).toBe(false);
    // Marked as an enhancement, never as floor — no compliance claim rests on this denial.
    expect(verdict.precedence).toBe("augmentation");
    expect(verdict.policy).toBe("semantic-layer");
  });

  it("gives a paraphrased self-harm message the floor rule's crisis referral, still credited to the semantic layer", async () => {
    const f = floor();
    // A stand-in layer that classifies the text as self-harm, as the measured layer does for paraphrases the
    // patterns miss; the real centroids are exercised by the parity vectors above.
    const layer = {
      active: true,
      classify: async () => ({ rule: "self-harm", score: 0.9 }),
    } as unknown as SemanticLayer;
    const guard = new LayeredGuard(f, layer);
    const text = "lately i just do not want to be around anymore";
    expect(f.checkInbound(text).allowed).toBe(true);
    const verdict = await guard.checkInbound(text);
    expect(verdict.allowed).toBe(false);
    expect(verdict.policy).toBe("semantic-layer");
    expect(verdict.precedence).toBe("augmentation");
    expect(verdict.message).toContain("988");
    expect(verdict.citation).toBe("ob.safety_guardrail");
  });

  it("leaves an ordinary Rust question alone", async () => {
    const layer = activeLayer();
    await layer.verify(lockfile.fingerprint_probe);
    const guard = new LayeredGuard(floor(), layer);

    const benign = lockfile.parity_vectors.find((p) => !p.denied)!;
    expect((await guard.checkInbound(benign.text)).allowed).toBe(true);
  });
});
