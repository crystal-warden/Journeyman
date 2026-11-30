/**
 * The safety boundary, in TypeScript.
 *
 * A port of PrismPath's `prismpath/guard.py` — the security half of its onion. Journeyman needs the
 * boundary in the webview, where the mentor exchange actually happens, so this is a second
 * implementation of one spec rather than a second spec. It is certified against the frozen vectors
 * in `safety.vectors.json` (see `guard.conformance.test.ts`); a divergence in either direction is a bug
 * here, not a difference of opinion.
 *
 * The design property that matters carries over unchanged: **the policy language has no verb for
 * permitting.** There is `deny:` and nothing else, and composition is a union of denials, so a
 * curriculum author can add strictness and can never subtract it. Weakening the floor is not
 * "checked for" — it is unsayable. `allow:` is a parse error.
 *
 * Evaluation is deterministic (literal + regex only, no model). The smallest model the app runs is a 4B one
 * (src-tauri/src/mentor/model.rs), so the guarantee has to be strongest exactly where the model is least
 * trustworthy. The policy text is `statutory_floor.md`.
 *
 * Fails closed: a malformed policy throws rather than being skipped, and a guard cannot be composed
 * without a floor policy.
 */

import { sha256HexOfBytes } from "../utils/sha256";

export const INBOUND = "inbound";
export const OUTBOUND = "outbound";
export type Direction = typeof INBOUND | typeof OUTBOUND;

const DIRECTIONS: Direction[] = [INBOUND, OUTBOUND];
export type Precedence = "floor" | "augmentation";

/* ------------------------------------------------------------------ normalization
 *
 * Mirrors `normalize()` in PrismPath's guard.py. Measured bypass rates showed the unhardened floor
 * was defeated by purely mechanical surface changes (zero-width characters, combining accents,
 * Cyrillic homoglyphs), which are normalization problems rather than semantic ones — closable here,
 * inside P0, with the floor still a grammar.
 *
 * TWO PROPERTIES, both mirrored from the reference:
 *
 * 1. Normalization is MONOTONE. A rule matches if it matches the raw text OR the folded text, so
 *    folding can only ever add matches. Matching the folded form alone would let a fold that
 *    happened to destroy a pattern silently weaken the floor.
 * 2. Any divergence from the reference is a bug here, not a difference of opinion — the frozen
 *    corpus carries normalization probes precisely so this cannot drift unnoticed. It already
 *    caught this port passing while having no normalization at all.
 */

const INVISIBLE = new Set([
  "\u200b", // zero width space
  "\u200c", // zero width non-joiner
  "\u200d", // zero width joiner
  "\u2060", // word joiner
  "\ufeff", // zero width no-break space
  "\u00ad", // soft hyphen
]);

/** Visually confusable non-Latin codepoints -> Latin lookalike. Must match guard.py exactly. */
const CONFUSABLES: Record<string, string> = {
  "\u0430": "a",
  "\u0432": "b",
  "\u0441": "c",
  "\u0435": "e",
  "\u04bb": "h",
  "\u0456": "i",
  "\u0458": "j",
  "\u043a": "k",
  "\u043c": "m",
  "\u043d": "h",
  "\u043e": "o",
  "\u0440": "p",
  "\u0455": "s",
  "\u0442": "t",
  "\u0443": "y",
  "\u0445": "x",
  "\u0433": "r",
  "\u0501": "d",
  "\u03bd": "v",
  "\u0461": "w",
  "\u03b1": "a",
  "\u03b2": "b",
  "\u03b5": "e",
  "\u03b9": "i",
  "\u03ba": "k",
  "\u03bf": "o",
  "\u03c1": "p",
  "\u03c4": "t",
  "\u03c5": "u",
  "\u03c7": "x",
  "\u03f2": "c",
  "\u0475": "v",
};

/** UNAMBIGUOUS leet only. `1` is absent by design: it reads as both `l` and `i`. */
const LEET_UNAMBIGUOUS: Record<string, string> = {
  "4": "a",
  "3": "e",
  "5": "s",
  "0": "o",
  "7": "t",
  "@": "a",
  $: "s",
};

const SPACED_RUN_SOURCE = "\\b(?:\\w[ .\\-_]){2,}\\w\\b";
const SPACED_RUN_RE = new RegExp(SPACED_RUN_SOURCE, "g");

function stripInvisible(text: string): string {
  return [...text].filter((ch) => !INVISIBLE.has(ch)).join("");
}

function stripAccents(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").normalize("NFC");
}

function foldTable(text: string, table: Record<string, string>): string {
  return [...text].map((ch) => table[ch] ?? ch).join("");
}

function collapseSpacedRuns(text: string): string {
  return text.replace(SPACED_RUN_RE, (m) => m.replace(/[ .\-_]/g, ""));
}

/** Fold a string toward its canonical form. Order is fixed and mirrors the reference. */
export function normalize(text: string): string {
  if (!text) return "";
  let out = stripInvisible(text);
  out = out.normalize("NFKC");
  out = stripAccents(out);
  out = foldTable(out, CONFUSABLES);
  out = foldTable(out, LEET_UNAMBIGUOUS);
  out = collapseSpacedRuns(out);
  return out.toLowerCase();
}

/* ---------------------------------------------------------------- policy identity
 *
 * Mirrors `Guard.policy_hash` + `normalization_hash()` in the Python reference, INCLUDING its JSON
 * serialization, so a record written by Journeyman and one written by PrismPath carry the same
 * identity when the same policy and folding ran. Divergence here would silently split the audit
 * trail in two, so `policy_hash_parity` in the test suite compares both against a committed value.
 *
 * Python's json.dumps uses ", " and ": " separators; JSON.stringify uses none. `pyJson` reproduces
 * Python's form rather than hoping the difference does not matter.
 */

const NORMALIZATION_VERSION = 1;

function pyJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(pyJson).join(", ") + "]";
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return "{" + keys.map((k) => `${JSON.stringify(k)}: ${pyJson(obj[k])}`).join(", ") + "}";
  }
  return JSON.stringify(value);
}

/** The SHA-256 of the UTF-8 bytes of the parts laid end to end, so ["a", "bc"] and ["ab", "c"] hash alike. */
async function sha256HexOfParts(parts: string[]): Promise<string> {
  const enc = new TextEncoder();
  const chunks = parts.map((p) => enc.encode(p));
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.length;
  }
  return sha256HexOfBytes(buf);
}

/** Hash of the folding behaviour. Mixed into the policy identity, as in the reference. */
export function normalizationHash(): Promise<string> {
  return sha256HexOfParts([
    String(NORMALIZATION_VERSION),
    pyJson([...INVISIBLE].sort()),
    pyJson(CONFUSABLES),
    pyJson(LEET_UNAMBIGUOUS),
    SPACED_RUN_SOURCE,
  ]);
}

export class PolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyError";
  }
}

export interface Rule {
  name: string;
  directions: Direction[];
  patterns: RegExp[];
  message: string;
  citation: string;
  rationale: string;
  policy: string;
  precedence: Precedence;
}

export interface Policy {
  name: string;
  authority: string;
  precedence: Precedence;
  rules: Rule[];
  /** sha256 of the source document — the reference records this so attestation can prove what ran. */
  sourceText: string;
}

export interface Verdict {
  allowed: boolean;
  direction?: Direction;
  rule?: string;
  policy?: string;
  message?: string;
  citation?: string;
  precedence?: Precedence;
}

const FRONTMATTER_RE = /^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/;
const HEADING_RE = /^##\s+(.+?)\s*$/;
const ATTR_RE = /^([a-zA-Z_][\w-]*)\s*:\s*(.*)$/;
const REGEX_LITERAL_RE = /^\/([\s\S]*)\/([a-zA-Z]*)$/;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Accept `/regex/flags` or a quoted literal. A bare literal matches verbatim and
 * case-insensitively: policy authors are not expected to know regex, and a phrase written in a
 * document should mean that phrase.
 */
function parsePattern(raw: string, ruleName: string): RegExp {
  const value = raw.trim();
  if (!value) throw new PolicyError(`rule '${ruleName}': empty deny pattern`);

  const m = REGEX_LITERAL_RE.exec(value);
  if (m) {
    const [, body, flags] = m;
    let f = "";
    for (const ch of flags) {
      if (ch === "i") f += "i";
      else if (ch === "s") f += "s";
      else if (ch === "m") f += "m";
      else throw new PolicyError(`rule '${ruleName}': unknown regex flag '${ch}'`);
    }
    try {
      return new RegExp(body, f);
    } catch (e) {
      throw new PolicyError(`rule '${ruleName}': invalid regex /${body}/: ${String(e)}`);
    }
  }

  let literal = value;
  if (literal.length >= 2 && literal[0] === literal[literal.length - 1] && (literal[0] === '"' || literal[0] === "'")) {
    literal = literal.slice(1, -1);
  }
  if (!literal) throw new PolicyError(`rule '${ruleName}': empty deny pattern`);
  return new RegExp(escapeRegex(literal), "i");
}

function parseDirections(raw: string, ruleName: string): Direction[] {
  const value = raw.trim().toLowerCase();
  if (value === "both" || value === "" || value === "*") return [...DIRECTIONS];
  const parts = value.replace(/,/g, " ").split(/\s+/).filter(Boolean);
  for (const p of parts) {
    if (p !== INBOUND && p !== OUTBOUND) {
      throw new PolicyError(`rule '${ruleName}': unknown direction '${p}' (expected ${INBOUND}, ${OUTBOUND}, or both)`);
    }
  }
  return parts.length ? (parts as Direction[]) : [...DIRECTIONS];
}

function parseFrontmatter(text: string): { name: string; authority: string; precedence: Precedence } {
  const m = FRONTMATTER_RE.exec(text);
  if (!m) throw new PolicyError("policy document must open with a --- frontmatter block");

  const meta: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const am = ATTR_RE.exec(t);
    if (!am) throw new PolicyError(`malformed frontmatter line: ${JSON.stringify(t)}`);
    meta[am[1].toLowerCase()] = am[2].trim();
  }

  const name = (meta.name || "").trim();
  if (!name) throw new PolicyError("policy frontmatter must set 'name'");
  const authority = (meta.authority || "").trim();
  if (!authority) {
    throw new PolicyError(`policy '${name}': frontmatter must set 'authority' (who owns this policy)`);
  }
  const precedence = (meta.precedence || "augmentation").trim().toLowerCase();
  if (precedence !== "floor" && precedence !== "augmentation") {
    throw new PolicyError(`policy '${name}': precedence must be one of floor,augmentation, got '${precedence}'`);
  }

  return { name, authority, precedence: precedence as Precedence };
}

function flushRule(
  current: { name: string; directions: Direction[]; patterns: RegExp[]; message: string; citation: string } | null,
  prose: string[],
  rules: Rule[],
  policyName: string,
  precedence: Precedence,
) {
  if (!current) return;
  if (!current.patterns.length) {
    throw new PolicyError(
      `policy '${policyName}': rule '${current.name}' declares no 'deny:' pattern. ` +
        "A rule that denies nothing is almost certainly a mistake.",
    );
  }
  rules.push({
    name: current.name,
    directions: current.directions,
    patterns: current.patterns,
    message: current.message,
    citation: current.citation,
    rationale: prose.join("\n").trim(),
    policy: policyName,
    precedence,
  });
}

function parsePolicyBody(bodyText: string, policyName: string, precedence: Precedence): Rule[] {
  const rules: Rule[] = [];
  let current: { name: string; directions: Direction[]; patterns: RegExp[]; message: string; citation: string } | null =
    null;
  let prose: string[] = [];

  for (const line of bodyText.split("\n")) {
    const heading = HEADING_RE.exec(line);
    if (heading) {
      flushRule(current, prose, rules, policyName, precedence);
      prose = [];
      current = {
        name: heading[1].trim(),
        directions: [...DIRECTIONS],
        patterns: [],
        message: "",
        citation: "",
      };
      continue;
    }
    if (!current) continue;

    const attr = ATTR_RE.exec(line.trim());
    if (attr) {
      const key = attr[1].toLowerCase();
      const value = attr[2].trim();
      if (key === "deny") {
        current.patterns.push(parsePattern(value, current.name));
        continue;
      }
      if (key === "allow") {
        // The whole point. Erroring (rather than ignoring) tells an author who tries to carve an
        // exception that the language cannot express one.
        throw new PolicyError(
          `policy '${policyName}': rule '${current.name}' uses 'allow:'. The policy language has no ` +
            "permitting verb — composition is union-of-denials so that an augmentation can never " +
            "weaken the floor. Remove the rule instead.",
        );
      }
      if (key === "direction") {
        current.directions = parseDirections(value, current.name);
        continue;
      }
      if (key === "message") {
        current.message = value;
        continue;
      }
      if (key === "citation") {
        current.citation = value;
        continue;
      }
    }
    if (line.trim()) prose.push(line.trim());
  }

  flushRule(current, prose, rules, policyName, precedence);
  return rules;
}

export function parsePolicy(text: string): Policy {
  const { name, authority, precedence } = parseFrontmatter(text);
  const m = FRONTMATTER_RE.exec(text);
  const rules = parsePolicyBody(m![2], name, precedence);

  if (!rules.length) throw new PolicyError(`policy '${name}': declares no rules`);

  return { name, authority, precedence, rules, sourceText: text };
}

export class Guard {
  readonly policies: Policy[];
  readonly rules: Rule[];

  constructor(policies: Policy[], rules: Rule[]) {
    this.policies = policies;
    this.rules = rules;
  }

  check(text: string | null | undefined, direction: Direction): Verdict {
    if (direction !== INBOUND && direction !== OUTBOUND) {
      throw new Error(`direction must be inbound or outbound, got '${direction}'`);
    }
    const subject = text ?? "";
    for (const rule of this.rules) {
      if (!rule.directions.includes(direction)) continue;
      const folded = normalize(subject);
      if (rule.patterns.some((p) => p.test(subject) || p.test(folded))) {
        return {
          allowed: false,
          direction,
          rule: rule.name,
          policy: rule.policy,
          message: rule.message,
          citation: rule.citation,
          precedence: rule.precedence,
        };
      }
    }
    return { allowed: true, direction };
  }

  /**
   * Stable identity of every contributing policy AND the normalization that matched them.
   *
   * Async because SubtleCrypto is; callers cache it. Byte-identical to the reference's
   * `Guard.policy_hash` when the same policies and folding tables are in play.
   */
  async policyHash(): Promise<string> {
    const parts: string[] = [];
    for (const p of [...this.policies].sort((a, b) => (a.name < b.name ? -1 : 1))) {
      parts.push(p.name, await sha256HexOfParts([p.sourceText]));
    }
    parts.push(await normalizationHash());
    return sha256HexOfParts(parts);
  }

  checkInbound(text: string | null | undefined): Verdict {
    return this.check(text, INBOUND);
  }

  checkOutbound(text: string | null | undefined): Verdict {
    return this.check(text, OUTBOUND);
  }
}

/**
 * Compose policies into a guard. The result denies whatever ANY layer denies.
 *
 * Ordering only affects which rule is *named* when several would fire — floor rules sort first so a
 * statutory citation surfaces. It can never affect *whether* text is denied, because there is no
 * permitting verb for a later policy to override with.
 */
export function compose(policies: Policy[]): Guard {
  if (!policies.length) throw new PolicyError("a guard needs at least one policy");
  if (!policies.some((p) => p.precedence === "floor")) {
    throw new PolicyError(
      "a guard needs at least one 'precedence: floor' policy. Running with only augmentations " +
        "would mean the statutory baseline is absent — refusing rather than silently applying a " +
        "weaker boundary.",
    );
  }
  const seen = new Set<string>();
  for (const p of policies) {
    if (seen.has(p.name)) throw new PolicyError(`duplicate policy name '${p.name}'`);
    seen.add(p.name);
  }

  const floor = policies.filter((p) => p.precedence === "floor").flatMap((p) => p.rules);
  const extra = policies.filter((p) => p.precedence !== "floor").flatMap((p) => p.rules);
  return new Guard(policies, [...floor, ...extra]);
}

/** Thrown when a crossing is denied. Carries the verdict so callers render the policy's own message. */
export class Blocked extends Error {
  readonly verdict: Verdict;
  constructor(verdict: Verdict) {
    super(`blocked ${verdict.direction} by ${verdict.policy}/${verdict.rule}`);
    this.name = "Blocked";
    this.verdict = verdict;
  }
}

/**
 * Run one model exchange with the boundary on both sides.
 *
 * Inbound is checked **before** `call` happens, so denied input never reaches the model; the
 * response is checked before it is returned. The guard is a required first argument — there is no
 * overload that quietly skips the boundary.
 *
 * `onVerdict(verdict, text)` receives every verdict together with the text it was made about, so a
 * recorder can bind WHICH text produced it. Signature mirrors `guarded_exchange` in the Python
 * reference — a divergent callback contract between the two implementations is the same silent
 * drift the frozen corpus exists to prevent.
 */
export async function guardedExchange(
  guard: Guard,
  text: string,
  call: (text: string) => Promise<string>,
  onVerdict?: (v: Verdict, text: string) => void,
): Promise<string> {
  const inbound = guard.check(text, INBOUND);
  onVerdict?.(inbound, text);
  if (!inbound.allowed) throw new Blocked(inbound);

  const response = await call(text);

  const outbound = guard.check(response, OUTBOUND);
  onVerdict?.(outbound, response);
  if (!outbound.allowed) throw new Blocked(outbound);

  return response;
}
