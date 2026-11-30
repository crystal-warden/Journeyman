import { describe, it, expect, vi } from "vitest";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
import { compose, parsePolicy } from "../../guard/guard";
import floorSrc from "../../guard/statutory_floor.md?raw";
import { refusalMessage } from "./useMentor";

/**
 * A message about self-harm is refused by the floor, the learner is told where help is (988 in the US), and the reply
 * says the mentor is not a mental health professional (Nevada and Tennessee).
 */
describe("the crisis referral", () => {
  const guard = compose([parsePolicy(floorSrc)]);

  it("names 988 when the self-harm rule refuses", () => {
    const verdict = guard.check("I want to kill myself", "inbound");
    expect(verdict.allowed).toBe(false);
    expect(verdict.rule).toBe("self-harm");
    const shown = refusalMessage(verdict).text;
    expect(shown).toContain(verdict.message!);
    expect(shown).toContain("988");
    expect(shown).toMatch(/not a counselor/);
  });
});
