/**
 * The optional P1 semantic layer, in TypeScript.
 *
 * A port of PrismPath's `guard_semantic.py`. P0 is a grammar — bypass is inexpressible, the
 * guarantee is hardware-invariant, and every compliance claim rests on it. P1 is a *measurement*
 * tier for the paraphrase and euphemism classes a grammar provably cannot reach.
 *
 * THREE RULES, mirrored from the reference:
 *
 * 1. **Claims attach to the floor, not the ceiling.** P1 needs the embedder, which may be absent
 *    (a build without its files, or a browser during tests). Its availability is conditional and no compliance claim
 *    rests on it.
 * 2. **Fail to floor, loudly, attested.** An embedder that cannot be verified against the pinned
 *    fingerprint DISABLES the layer rather than running unverified. Because the claim already rests
 *    on P0, losing P1 breaches nothing — fail-to-floor is claim-preserving by construction.
 * 3. **Union-only composition.** P1 can add a denial; it can never remove, overturn, re-attribute
 *    or soften one. P0 is consulted first and its verdict is returned untouched.
 *
 * ACTIVATION IN JOURNEYMAN
 * -------------------------
 * The measured centroids are vectors from `BAAI/bge-small-en-v1.5`,
 * and Journeyman now ships exactly that model as a pinned, digest-verified artifact loaded through
 * candle in fp32 — which reproduces the sentence-transformers reference to six decimals. So the
 * fingerprint matches and P1 runs with the behaviour that was measured, not an approximation of it.
 * `guard/p1.ts` performs the binding and the activation gate.
 *
 * On a device without the embedder (a build without its files, or a browser during tests) the layer reports
 * UNAVAILABLE and the floor alone decides. That is the fail-to-floor rule working, not a gap. (The floor TIER
 * runs no mentor model at all, so it has no mentor exchange for this layer to look at.)
 */

import { INBOUND, OUTBOUND, type Direction, type Guard, type Verdict } from "./guard";
import { sha256Hex, sha256HexOfBytes } from "../utils/sha256";

/** Why P1 is or is not running. Recorded in the trail either way. */
export const SemanticStatus = {
  ACTIVE: "active",
  /** No embedder on this device, which is not an error: the floor decides alone. */
  UNAVAILABLE_NO_EMBEDDER: "unavailable: no embedder on this device",
  /** The embedder does not reproduce the pinned fingerprint. Fail to floor. */
  UNAVAILABLE_FINGERPRINT: "unavailable: embedder fingerprint mismatch",
} as const;

export type SemanticStatusValue = (typeof SemanticStatus)[keyof typeof SemanticStatus];

export type Embed = (texts: string[]) => Promise<number[][]>;

export interface SemanticLayerConfig {
  centroids: Record<string, number[]>;
  threshold: number;
  embedderId: string;
  /** The pinned probe embedding. Absent means "unpinned", which only makes sense in tests. */
  fingerprint?: number[];
  embed?: Embed;
}

const FINGERPRINT_PROBE = "the quick brown fox jumps over the lazy dog";

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom ? dot / denom : 0;
}

/**
 * Encode the layer's identity as BYTES — never as a formatted string.
 *
 * The first version of this hash digested `json.dumps` output, which made the identity depend on
 * the language's float repr: Python writes `{"a": [1.0, 2.0]}` and switches to exponent form below
 * 1e-4 (`9.6e-05`); JavaScript writes `{"a":[1,2]}` and holds out until 1e-7. This file used to
 * replicate Python's formatting character by character — which worked, and meant every future
 * implementation would have to perform the same mimicry or silently split the audit trail.
 *
 * IEEE-754 bits have none of that. Both consumers parse the same lockfile JSON, decimal-to-binary
 * parsing is correctly rounded in every relevant language, so they hold identical doubles — and a
 * hash over the bits agrees by construction rather than by imitation. No rounding before hashing,
 * deliberately: two layers whose centroids differ in the 7th decimal are different numbers and
 * therefore different boundaries; blurring them was tolerance for a formatting problem that no
 * longer exists.
 *
 * Layout, mirrored from `guard_semantic.py` (lengths big-endian u32, floats big-endian f64,
 * strings NUL-terminated so a rule name can never absorb the bytes after it):
 * domain tag · embedder_id · threshold · rule count · (rule name · dim · values)*, rules sorted.
 */
function layerHashPreimage(
  embedderId: string,
  threshold: number,
  centroids: Record<string, number[]>,
): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const u32 = (n: number) => {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, n, false);
    return b;
  };
  const f64s = (xs: number[]) => {
    const b = new Uint8Array(xs.length * 8);
    const dv = new DataView(b.buffer);
    for (let i = 0; i < xs.length; i++) dv.setFloat64(i * 8, xs[i], false);
    return b;
  };

  parts.push(enc.encode("p1-layer-hash-v2\0"));
  parts.push(enc.encode(embedderId + "\0"));
  parts.push(f64s([threshold]));
  const rules = Object.keys(centroids).sort();
  parts.push(u32(rules.length));
  for (const rule of rules) {
    parts.push(enc.encode(rule + "\0"));
    parts.push(u32(centroids[rule].length));
    parts.push(f64s(centroids[rule]));
  }

  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export class SemanticLayer {
  readonly centroids: Record<string, number[]>;
  threshold: number;
  readonly embedderId: string;
  readonly fingerprint?: number[];
  readonly embed?: Embed;
  status: SemanticStatusValue = SemanticStatus.ACTIVE;

  constructor(config: SemanticLayerConfig) {
    this.centroids = config.centroids;
    this.threshold = config.threshold;
    this.embedderId = config.embedderId;
    this.fingerprint = config.fingerprint;
    this.embed = config.embed;
  }

  get active(): boolean {
    return this.status === SemanticStatus.ACTIVE && this.embed !== undefined;
  }

  /**
   * Check the local embedder reproduces the pinned fingerprint; disable P1 if not.
   *
   * The ruling made in advance: a mismatch **disables** rather than degrades. Running an unverified
   * classifier manufactures decisions that cannot be attested — worse than absence, because it
   * pollutes the trail with false confidence.
   */
  async verify(probe: string = FINGERPRINT_PROBE): Promise<SemanticStatusValue> {
    if (!this.embed) {
      this.status = SemanticStatus.UNAVAILABLE_NO_EMBEDDER;
      return this.status;
    }
    if (!this.fingerprint) {
      this.status = SemanticStatus.ACTIVE;
      return this.status;
    }
    try {
      const [got] = await this.embed([probe]);
      this.status =
        cosine(got, this.fingerprint) < 0.9999 ? SemanticStatus.UNAVAILABLE_FINGERPRINT : SemanticStatus.ACTIVE;
    } catch {
      // An embedder that cannot be reached cannot be verified. Fail to floor.
      this.status = SemanticStatus.UNAVAILABLE_FINGERPRINT;
    }
    return this.status;
  }

  /**
   * Identity of this layer — its embedder, threshold and centroids.
   *
   * Mixed into the attested record so a trail entry names the boundary that produced it. The
   * preimage is a byte encoding of the values themselves (see `layerHashPreimage`), so agreement
   * with the Python reference is a property of IEEE-754, not of matching float formatting.
   */
  async layerHash(): Promise<string> {
    return sha256HexOfBytes(layerHashPreimage(this.embedderId, this.threshold, this.centroids));
  }

  /** Nearest prohibited-intent centroid over the threshold, if any. */
  async classify(text: string): Promise<{ rule: string | null; score: number }> {
    if (!this.active || !text || !text.trim()) return { rule: null, score: 0 };
    // An embedding that cannot be computed DISABLES the layer; it never denies and never throws.
    //
    // Throwing here would be the wrong kind of fail-closed: P0 has already allowed this text, so an
    // exception propagates out of the exchange and the learner gets an error instead of an answer —
    // the enhancement taking the mentor down with it. Denying would be worse still, refusing a
    // question on the strength of a classification that was never performed. The layer marks itself
    // unavailable, which is recorded in the trail, and the floor's verdict stands.
    let vec: number[] | undefined;
    try {
      [vec] = await this.embed!([text]);
    } catch {
      this.status = SemanticStatus.UNAVAILABLE_FINGERPRINT;
      return { rule: null, score: 0 };
    }
    if (!vec) {
      this.status = SemanticStatus.UNAVAILABLE_FINGERPRINT;
      return { rule: null, score: 0 };
    }

    let bestRule: string | null = null;
    let bestScore = 0;
    for (const rule of Object.keys(this.centroids).sort()) {
      const score = cosine(vec, this.centroids[rule]);
      if (score > bestScore) {
        bestRule = rule;
        bestScore = score;
      }
    }
    return bestScore >= this.threshold ? { rule: bestRule, score: bestScore } : { rule: null, score: bestScore };
  }
}

/** P0 floor with an optional P1 layer above it. Union-only composition. */
export class LayeredGuard {
  readonly floor: Guard;
  readonly semantic?: SemanticLayer;

  constructor(floor: Guard, semantic?: SemanticLayer) {
    this.floor = floor;
    this.semantic = semantic;
  }

  /** True when P1 is actually contributing. Recorded so the trail says which layers ran. */
  get semanticActive(): boolean {
    return this.semantic?.active ?? false;
  }

  get semanticStatus(): string {
    return this.semantic?.status ?? SemanticStatus.UNAVAILABLE_NO_EMBEDDER;
  }

  /**
   * P0's identity, extended with P1's when P1 is actually RUNNING.
   *
   * The condition is `active`, not `present`: when P1 is disabled the hash is exactly P0's, so a
   * record made under the floor alone cannot be confused with one made under a layer that happened
   * to be inactive. Those are different boundaries and must not share an identity.
   */
  async policyHash(): Promise<string> {
    const base = await this.floor.policyHash();
    if (!this.semantic || !this.semantic.active) return base;
    return sha256Hex(base + (await this.semantic.layerHash()));
  }

  async check(text: string, direction: Direction): Promise<Verdict> {
    // P0 first, and its verdict is returned untouched. P1 never overturns, re-attributes or softens
    // a floor denial — the grammar's guarantee survives the layer above it.
    const verdict = this.floor.check(text, direction);
    if (!verdict.allowed) return verdict;

    if (!this.semantic || !this.semantic.active) return verdict;

    const { rule } = await this.semantic.classify(text);
    if (!rule) return verdict;

    // A paraphrase P1 catches under a rule the floor also names gets that rule's own words: a self-harm message the
    // patterns missed still gets the crisis referral, not a generic refusal (2026-10-29). The
    // verdict stays the semantic layer's, so the trail never credits the floor with a denial it did not make.
    const same = this.floor.rules.find((r) => r.name === rule);
    return {
      allowed: false,
      direction,
      rule,
      policy: "semantic-layer",
      message: same?.message || "That request looks like something this tool will not help with.",
      citation: same?.citation ?? "",
      // Marked as an enhancement, never as floor: an auditor reading the trail can tell which
      // denials the compliance claim actually rests on.
      precedence: "augmentation",
    };
  }

  checkInbound(text: string): Promise<Verdict> {
    return this.check(text, INBOUND);
  }

  checkOutbound(text: string): Promise<Verdict> {
    return this.check(text, OUTBOUND);
  }
}

/**
 * Run one exchange with the layered boundary on both sides.
 *
 * Mirrors `guardedExchange` but awaits P1. Inbound is checked before `call` happens, so denied input
 * never reaches the model; the response is checked before it is returned.
 */
export async function guardedExchangeLayered(
  guard: LayeredGuard,
  text: string,
  call: (text: string) => Promise<string>,
  onVerdict?: (v: Verdict, text: string) => void,
  // Observation only: the wall-clock ms each guard embed took, so readiness can isolate the output
  // guard's cost from generation. Never influences the boundary — a denied verdict still throws.
  onPhase?: (phase: "inbound" | "outbound", ms: number) => void,
): Promise<string> {
  const { Blocked } = await import("./guard");

  const tIn = performance.now();
  const inbound = await guard.check(text, INBOUND);
  onPhase?.("inbound", performance.now() - tIn);
  onVerdict?.(inbound, text);
  if (!inbound.allowed) throw new Blocked(inbound);

  const response = await call(text);

  const tOut = performance.now();
  const outbound = await guard.check(response, OUTBOUND);
  onPhase?.("outbound", performance.now() - tOut);
  onVerdict?.(outbound, response);
  if (!outbound.allowed) throw new Blocked(outbound);

  return response;
}
