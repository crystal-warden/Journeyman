/**
 * The append-only Merkle log under the ledger — a Merkle Mountain Range in the RFC-6962 formulation.
 *
 * Why this shape: the ledger is the credentialing moat, and it
 * must survive appends AND cross-device merges without invalidating existing attestations. An
 * append-only Merkle log gives that structurally — appending never rewrites earlier nodes, so an
 * inclusion proof or a countersignature over a past range stays valid forever — plus O(log n)
 * inclusion proofs and CONSISTENCY proofs (log@m is a prefix of log@n) that a remote witness can
 * check from the two roots alone. The MMR "peaks" are the perfect subtrees the MTH split produces;
 * we expose the RFC-6962 algorithms because they are precisely specified and testable.
 *
 * RFC-6962 §2.1 domain separation retires the old Bitcoin-style tree in `anchor.ts` (which duplicated
 * an odd last leaf — the CVE-2012-2459 ambiguity): a leaf is H(0x00 ‖ data), an internal node is
 * H(0x01 ‖ left ‖ right), and there is no duplication.
 *
 * Pure and dependency-free (one sha256), so the whole accumulator is unit-tested with plain arrays.
 */
import { sha256Hex } from "../utils/sha256";

// Domain-separation prefixes as single bytes (U+0000 / U+0001 encode to 0x00 / 0x01).
const LEAF = "\u0000";
const NODE = "\u0001";

/** Leaf hash: H(0x00 ‖ data). `data` is opaque (the ledger passes a session contentId). */
export function hashLeaf(data: string): Promise<string> {
  return sha256Hex(LEAF + data);
}

/** Internal node hash: H(0x01 ‖ left ‖ right). */
export function hashNode(left: string, right: string): Promise<string> {
  return sha256Hex(NODE + left + right);
}

/** Largest power of two STRICTLY less than n (n ≥ 2). */
function splitPoint(n: number): number {
  let k = 1;
  while (k << 1 < n) k <<= 1;
  return k;
}

/**
 * Merkle Tree Hash (RFC-6962 §2.1) over the ordered `leaves`. Deterministic ⇒ two devices with the
 * same leaves compute the same root. Empty tree = H(""), by the RFC.
 */
export async function mth(leaves: string[]): Promise<string> {
  if (leaves.length === 0) return sha256Hex("");
  if (leaves.length === 1) return hashLeaf(leaves[0]);
  const k = splitPoint(leaves.length);
  const [l, r] = [await mth(leaves.slice(0, k)), await mth(leaves.slice(k))];
  return hashNode(l, r);
}

/**
 * Audit path for leaf `m` (0-based) in `leaves` (RFC-6962 §2.1.1), leaf→root order-compatible with
 * `verifyInclusion`. The proof is the sibling hashes needed to recompute the root.
 */
export async function inclusionProof(leaves: string[], m: number): Promise<string[]> {
  const n = leaves.length;
  if (m < 0 || m >= n) throw new Error(`leaf ${m} out of range for size ${n}`);
  if (n === 1) return [];
  const k = splitPoint(n);
  if (m < k) return [...(await inclusionProof(leaves.slice(0, k), m)), await mth(leaves.slice(k))];
  return [...(await inclusionProof(leaves.slice(k), m - k)), await mth(leaves.slice(0, k))];
}

async function reconstructRoot(m: number, n: number, leaf: string, proof: string[]): Promise<string> {
  if (n === 1) return leaf;
  const k = splitPoint(n);
  const sib = proof[proof.length - 1];
  const rest = proof.slice(0, -1);
  if (m < k) return hashNode(await reconstructRoot(m, k, leaf, rest), sib);
  return hashNode(sib, await reconstructRoot(m - k, n - k, leaf, rest));
}

/** Verify that `data` is the `m`-th of `n` leaves committed by `root`, from the proof alone. */
export async function verifyInclusion(
  data: string,
  m: number,
  n: number,
  proof: string[],
  root: string,
): Promise<boolean> {
  if (m < 0 || m >= n) return false;
  const recomputed = await reconstructRoot(m, n, await hashLeaf(data), proof);
  return recomputed === root;
}

/**
 * Consistency proof that the first `m` leaves are an unchanged prefix of all `n` (RFC-6962 §2.1.2):
 * the sibling hashes a verifier holding root@m and root@n needs to confirm the prefix from the roots
 * alone. This is what lets a countersignature over the first m sessions stay valid as the log grows.
 */
export async function consistencyProof(leaves: string[], m: number): Promise<string[]> {
  const n = leaves.length;
  if (m < 0 || m > n) throw new Error(`bad consistency range m=${m} n=${n}`);
  if (m === 0 || m === n) return [];
  return subproof(m, leaves, true);
}

async function subproof(m: number, d: string[], b: boolean): Promise<string[]> {
  const n = d.length;
  if (m === n) return b ? [] : [await mth(d)];
  const k = splitPoint(n);
  if (m <= k) return [...(await subproof(m, d.slice(0, k), b)), await mth(d.slice(k))];
  return [...(await subproof(m - k, d.slice(k), false)), await mth(d.slice(0, k))];
}

/** Verify a consistency proof between root@m (`oldRoot`) and root@n (`newRoot`), from the proof alone. */
export async function verifyConsistency(
  m: number,
  n: number,
  oldRoot: string,
  newRoot: string,
  proof: string[],
): Promise<boolean> {
  if (m < 0 || n < m) return false;
  if (m === 0) return proof.length === 0; // empty prefix is consistent with anything
  if (m === n) return proof.length === 0 && oldRoot === newRoot;

  // When m is a perfect tree, its root is known (== oldRoot) and omitted from the proof; otherwise
  // the proof leads with that shared-subtree hash. (RFC-6962 §2.1.2 verification.)
  const isPerfect = (m & (m - 1)) === 0;
  const seed = isPerfect ? oldRoot : proof[0];
  let i = isPerfect ? 0 : 1;
  if (seed === undefined) return false;

  let node = m - 1;
  let last = n - 1;
  while (node & 1) {
    node >>= 1;
    last >>= 1;
  }
  let fr = seed; // recomputes oldRoot
  let sr = seed; // recomputes newRoot
  while (node > 0) {
    if (i >= proof.length) return false;
    if (node & 1) {
      fr = await hashNode(proof[i], fr);
      sr = await hashNode(proof[i], sr);
      i++;
    } else if (node < last) {
      sr = await hashNode(sr, proof[i]);
      i++;
    }
    node >>= 1;
    last >>= 1;
  }
  while (last > 0) {
    if (i >= proof.length) return false;
    sr = await hashNode(sr, proof[i]);
    i++;
    last >>= 1;
  }
  return i === proof.length && fr === oldRoot && sr === newRoot;
}
