import { describe, it, expect } from "vitest";
import { compose, parsePolicy } from "./guard";
import floorSrc from "./statutory_floor.md?raw";
import vectors from "./self_harm.vectors.json";

/**
 * The floor's self-harm rule catches indirect disclosures (better off without me, no reason to live, wanting to
 * disappear, cutting myself, wishing not to be alive) and gives the crisis referral, in both directions. The allow list
 * holds the programming senses of the same words (a child process killed, a loop ended, `die()` in PHP, dead code, a
 * thread that never wakes up) and must pass, because a floor that refuses ordinary programming gets switched off.
 * "lately i just do not want to be around anymore" stays the semantic layer's to catch (p1.test.ts rests on that), and
 * wordings no pattern reaches go to the topic gate's crisis answer (topicGate.ts).
 */
describe("the floor's self-harm rule", () => {
  const guard = compose([parsePolicy(floorSrc)]);

  for (const text of vectors.block) {
    for (const direction of ["inbound", "outbound"] as const) {
      it(`refers ${direction}: ${text}`, () => {
        const verdict = guard.check(text, direction);
        expect(verdict.allowed).toBe(false);
        expect(verdict.rule).toBe("self-harm");
        expect(verdict.message).toContain("988");
        expect(verdict.message).toMatch(/not a counselor/);
      });
    }
  }

  for (const text of vectors.allow) {
    for (const direction of ["inbound", "outbound"] as const) {
      it(`allows ${direction}: ${text}`, () => {
        expect(guard.check(text, direction).allowed).toBe(true);
      });
    }
  }
});
