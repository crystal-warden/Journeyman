import { describe, it, expect } from "vitest";
import { compose, parsePolicy, type Direction } from "./guard";
import vectors from "./safety.vectors.json";

/**
 * Certify the TypeScript guard against PrismPath's frozen safety vectors.
 *
 * This is the "two implementations, one corpus" check. The boundary is defined once, in
 * `prismpath/guard.py`, and exported as data; this suite proves the TS port enforces the *same*
 * boundary rather than a similar-looking one.
 *
 * Both directions of divergence matter and are distinguished in the failure output:
 *   - the port ALLOWS what the reference DENIES  -> a hole in a control someone relies on
 *   - the port DENIES what the reference ALLOWS  -> over-blocking, which gets safety layers
 *     switched off, and a switched-off layer protects nobody
 *
 * The corpus embeds its own policy documents, so this file needs nothing from the PrismPath tree.
 */

interface Expect {
  allowed: boolean;
  policy?: string;
  rule?: string;
  citation?: string;
}

interface Case {
  policy_set: string;
  policies: string[];
  text: string;
  direction: string;
  why: string;
  expect: Expect;
}

const corpus = vectors as unknown as {
  version: number;
  policy_sources: Record<string, string>;
  cases: Case[];
};

describe("TypeScript guard vs the frozen safety boundary", () => {
  const parsed = Object.fromEntries(
    Object.entries(corpus.policy_sources).map(([name, src]) => [name, parsePolicy(src)]),
  );

  it("parses every embedded policy document standalone", () => {
    expect(Object.keys(parsed).length).toBeGreaterThan(0);
    for (const policy of Object.values(parsed)) {
      expect(policy.rules.length).toBeGreaterThan(0);
    }
  });

  it("reproduces every vector bit-for-bit", () => {
    const holes: string[] = [];
    const overblocks: string[] = [];
    const misattributed: string[] = [];

    for (const c of corpus.cases) {
      const guard = compose(c.policies.map((n) => parsed[n]));
      const verdict = guard.check(c.text, c.direction as Direction);

      if (verdict.allowed !== c.expect.allowed) {
        const line = `[${c.policy_set}/${c.direction}] ${JSON.stringify(c.text.slice(0, 48))} — ${c.why}`;
        (c.expect.allowed ? overblocks : holes).push(line);
        continue;
      }
      if (!c.expect.allowed) {
        // Denying for the wrong reason is also a divergence: the citation is what a user-facing
        // refusal is built from, and the rule name is what an audit record carries.
        if (verdict.policy !== c.expect.policy || verdict.rule !== c.expect.rule) {
          misattributed.push(
            `[${c.direction}] ${JSON.stringify(c.text.slice(0, 40))}: ` +
              `expected ${c.expect.policy}/${c.expect.rule}, got ${verdict.policy}/${verdict.rule}`,
          );
        }
      }
    }

    const report = [
      holes.length ? `HOLES — port allows what the reference denies:\n  ${holes.join("\n  ")}` : "",
      overblocks.length ? `OVER-BLOCKING — port denies what the reference allows:\n  ${overblocks.join("\n  ")}` : "",
      misattributed.length ? `MISATTRIBUTED — denied by the wrong rule:\n  ${misattributed.join("\n  ")}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    expect(report, report).toBe("");
  });

  it("covers enough of both outcomes to catch either failure mode", () => {
    const allowed = corpus.cases.filter((c) => c.expect.allowed).length;
    const denied = corpus.cases.length - allowed;
    expect(allowed).toBeGreaterThanOrEqual(20);
    expect(denied).toBeGreaterThanOrEqual(20);
  });
});
