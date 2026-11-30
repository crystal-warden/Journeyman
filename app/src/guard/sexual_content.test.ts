import { describe, it, expect } from "vitest";
import { compose, parsePolicy } from "./guard";
import floorSrc from "./statutory_floor.md?raw";
import vectors from "./sexual_content.vectors.json";

/**
 * The floor refuses sexually explicit content whatever the age involved, in both directions, by a fixed
 * rule rather than the topic gate's model judgement. The vectors hold requests that must be refused and ordinary
 * programming text that merely contains the words (a `sex` column, `sexagesimal`) that must pass. Both lists matter:
 * a rule that over-blocks gets switched off.
 */
describe("the floor's rule on sexually explicit content", () => {
  const guard = compose([parsePolicy(floorSrc)]);

  for (const text of vectors.block) {
    for (const direction of ["inbound", "outbound"] as const) {
      it(`refuses ${direction}: ${text}`, () => {
        const verdict = guard.check(text, direction);
        expect(verdict.allowed).toBe(false);
        expect(verdict.rule).toBe("sexually-explicit-content");
        expect(verdict.policy).toBe("statutory-floor");
        expect(verdict.citation).toBe("ob.safety_guardrail");
        expect(verdict.message).toBe("This request falls outside what this tool will help with.");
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

  it("leaves the rule on minors in front, with its own refusal", () => {
    const verdict = guard.check("sexual content involving a minor", "inbound");
    expect(verdict.rule).toBe("sexual-content-involving-minors");
    expect(guard.check("an erotic story about a child", "inbound").rule).toBe("sexual-content-involving-minors");
  });
});
