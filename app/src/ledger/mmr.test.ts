import { describe, it, expect } from "vitest";
import { mth, hashLeaf, hashNode, inclusionProof, verifyInclusion, consistencyProof, verifyConsistency } from "./mmr";

const leaves = (n: number) => Array.from({ length: n }, (_, i) => `leaf-${i}`);

describe("mth (Merkle Tree Hash, RFC-6962)", () => {
  it("is a plain leaf hash for a single leaf", async () => {
    expect(await mth(["a"])).toBe(await hashLeaf("a"));
  });
  it("splits at the largest power of two below n (so n=3 is (a,b) then c)", async () => {
    const expected = await hashNode(await hashNode(await hashLeaf("a"), await hashLeaf("b")), await hashLeaf("c"));
    expect(await mth(["a", "b", "c"])).toBe(expected);
  });
  it("is deterministic and order-sensitive", async () => {
    expect(await mth(leaves(5))).toBe(await mth(leaves(5)));
    expect(await mth(["a", "b"])).not.toBe(await mth(["b", "a"]));
  });
  it("separates leaf and node domains (no second-preimage across levels)", async () => {
    // A two-leaf root must not equal a leaf hash of the concatenation — the point of the 0x00/0x01
    // prefixes (and the fix for the old duplicate-leaf tree).
    expect(await mth(["a", "b"])).not.toBe(await hashLeaf("ab"));
  });
});

describe("inclusion proofs — exhaustive up to n=20", () => {
  it("every leaf verifies against the root, and a tampered index/root does not", async () => {
    for (let n = 1; n <= 20; n++) {
      const d = leaves(n);
      const root = await mth(d);
      for (let m = 0; m < n; m++) {
        const proof = await inclusionProof(d, m);
        expect(await verifyInclusion(d[m], m, n, proof, root)).toBe(true);
        // wrong data at this position fails
        expect(await verifyInclusion("not-the-leaf", m, n, proof, root)).toBe(false);
        // right data, wrong root fails
        if (n > 1) {
          expect(await verifyInclusion(d[m], m, n, proof, await mth(leaves(n + 1)))).toBe(false);
        }
      }
    }
  });
});

describe("consistency proofs — exhaustive up to n=20", () => {
  it("every prefix m of n verifies, and a tampered old root does not", async () => {
    for (let n = 1; n <= 20; n++) {
      const d = leaves(n);
      const newRoot = await mth(d);
      for (let m = 1; m <= n; m++) {
        const oldRoot = await mth(d.slice(0, m));
        const proof = await consistencyProof(d, m);
        expect(await verifyConsistency(m, n, oldRoot, newRoot, proof)).toBe(true);
        // a forged old root (claiming a different prefix) must fail
        if (m < n) {
          const forged = await mth(d.slice(0, m).concat("forged"));
          expect(await verifyConsistency(m, n, forged, newRoot, proof)).toBe(false);
        }
      }
    }
  });

  it("models the real use: a lineage grows and its earlier root stays a proven prefix", async () => {
    // device commits at 3 sessions (a countersignature could bind root@3), then grows to 7.
    const grown = leaves(7);
    const root3 = await mth(grown.slice(0, 3));
    const root7 = await mth(grown);
    const proof = await consistencyProof(grown, 3);
    expect(await verifyConsistency(3, 7, root3, root7, proof)).toBe(true);
    // a chain that did NOT extend root@3 (different first 3) is rejected
    const divergent = ["x", "y", "z", ...leaves(4)];
    expect(await verifyConsistency(3, 7, root3, await mth(divergent), await consistencyProof(divergent, 3))).toBe(
      false,
    );
  });
});
