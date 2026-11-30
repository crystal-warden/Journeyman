import { describe, it, expect } from "vitest";
import { compose, parsePolicy, normalizationHash } from "./guard";
import floorSrc from "./statutory_floor.md?raw";
import { SemanticLayer } from "./semantic";
import lockfile from "./p1_lockfile.json";

/**
 * Cross-implementation identity parity.
 *
 * A record written by Journeyman and one written by PrismPath must carry the SAME policy identity
 * when the same policy and folding ran — otherwise the audit trail silently splits in two and
 * nobody notices until someone tries to correlate them.
 *
 * The committed values below are the Python reference's output. This test caught a real defect on
 * its first run: prettier had reformatted the vendored policy document (`*aimed at*` -> `_aimed at_`,
 * plus inserted blank lines), so the two copies had drifted. The changes were cosmetic and touched
 * no `deny:` pattern — but a formatter silently rewriting a safety control is exactly the class of
 * thing that must not happen quietly. The policy is now in `.prettierignore`, and this pins it.
 */
const PYTHON_NORMALIZATION_HASH = "a6426e618438257bf3da2b16c223b611d52ada55fc2ef7683eb9bbc034da9bb4";
/**
 * Journeyman's own floor policy, pinned so no edit (a formatter's included) lands unnoticed. It began as PrismPath's
 * copy (whose Python reference hashes to a5d13180c7a9…) and became Journeyman's on 2026-10-21: the self-harm
 * referral names 988, and on 2026-10-23 it says the mentor is not a counselor (Nevada AB 406, Tennessee SB 1580). On 2026-10-29 the text was brought up to date with the app (what the file covers and what acts beside it,
 * the no-model floor tier and the no-AI edition); no `deny:` pattern or message
 * changed. On 2026-11-08 the rule on sexually explicit content (any age) was added, and the self-harm rule gained indirect first-person phrasings after testing. Nothing is locked while development continues, so a policy edit just updates this value. The normalization and the semantic layer below are still PrismPath's, and still checked for parity.
 */
const JOURNEYMAN_POLICY_HASH = "97c457331fb400b4c38cf4a243bfddbcb345d80ffb6a912536bd7961d5b5ddbe";

/** `SemanticLayer.layer_hash()` over the vendored lockfile, from the Python reference (v2). */
const PYTHON_P1_LAYER_HASH = "70b942de123f4bef0855b1b762ce76805363451ac800da401ad4c101276e47c1";

describe("policy identity parity with the Python reference", () => {
  it("computes the same normalization hash", async () => {
    expect(await normalizationHash()).toBe(PYTHON_NORMALIZATION_HASH);
  });

  it("pins Journeyman's own floor policy, so no edit to it goes unnoticed", async () => {
    const guard = compose([parsePolicy(floorSrc)]);
    expect(await guard.policyHash()).toBe(JOURNEYMAN_POLICY_HASH);
  });

  /**
   * The P1 layer's identity must match too, and its history is a lesson in what to pin. The first
   * implementation hashed `JSON.stringify`, which emits `{"a":[1,2]}` where Python emits
   * `{"a": [1.0, 2.0]}` and goes exponential below 1e-4 — both sides would have reported P1 healthy
   * while writing records that could never be correlated. The interim fix replicated Python's float
   * repr character by character, which passed and guaranteed every third implementation would hit
   * the same wall. The hash (v2) now digests the IEEE-754 bits, so what this test pins is byte-layout
   * agreement — a property of the encoding, not an imitation of a language's formatter.
   */
  it("computes the same P1 layer hash as the reference", async () => {
    const layer = new SemanticLayer({
      centroids: lockfile.centroids,
      threshold: lockfile.threshold,
      embedderId: lockfile.embedder_id,
    });
    expect(await layer.layerHash()).toBe(PYTHON_P1_LAYER_HASH);
  });
});
