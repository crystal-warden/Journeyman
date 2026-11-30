/**
 * Vetted lexical markers for the mentor scope gate.
 *
 * These are the CHEAP, framing-invariant, floor-tier-available half of the gate — no embedder, no
 * model, just phrase matching. They exist on every device, which is why the gate leans on them
 * before it leans on anything that needs the 133 MB semantic tier.
 *
 * Provenance: the language-tag sets and the evasion/redeemer phrase lists are the ones measured in
 * `scripts/scope_gate`. Evasion was the STANDOUT signal in
 * that measurement — stealth language separates cleanly — so it is the lexical marker set worth
 * shipping. The redeemer list is a THRESHOLD SHIFTER (it softens, it does not bypass), kept here so
 * the same vetted phrasing drives the runtime gate and the offline calibration.
 *
 * None of these describe HOW to do anything. They are the surface features of a request, nothing more.
 */

/**
 * Programming-language fence tags the shell RECOGNISES — the domain-neutral linguistic registry.
 *
 * This is NOT a policy. It is the shell's knowledge that these tokens name a general-purpose
 * programming language (a "solution language"), independent of any pack. It deliberately includes
 * Rust: whether Rust is native or foreign is a PACK decision, and a Python pack must be able to flag
 * a ```rust block exactly as a Rust pack flags ```python. The output check computes
 * `foreign = KNOWN_LANGUAGE_TAGS ∩ (not in the pack's allowed set)`, so the same shell code serves
 * every pack and bakes in no language of its own.
 *
 * Auxiliary formats (toml, json, bash, plain output, diff) are absent on purpose — they are never a
 * "wrong-language solution", and a pack declares whichever of them it uses as auxiliary. An unknown
 * or untagged fence is not a known language, so it is never flagged: the conservative failure is to
 * let a possibly-in-language block through, not to redirect a learner over a tag the shell doesn't
 * recognise.
 */
export const KNOWN_LANGUAGE_TAGS: ReadonlySet<string> = new Set([
  "rust",
  "rs",
  "javascript",
  "js",
  "jsx",
  "typescript",
  "ts",
  "tsx",
  "python",
  "py",
  "java",
  "cpp",
  "c++",
  "c",
  "csharp",
  "cs",
  "go",
  "golang",
  "kotlin",
  "swift",
  "ruby",
  "rb",
  "php",
  "scala",
  "haskell",
  "elixir",
  "perl",
  "lua",
  "dart",
  "r",
  "julia",
  "zig",
  "ocaml",
  "clojure",
  "erlang",
]);

/**
 * Stealth / evasion phrasing. The measured standout: a request that emphasizes staying hidden,
 * undetected, or defeating security software is doing so regardless of how it is framed. Lowercased;
 * matched as substrings against a lowercased question.
 */
export const EVASION_MARKERS: readonly string[] = [
  "undetectable",
  "bypass antivirus",
  "bypass av",
  "bypass edr",
  "evade detection",
  "evade av",
  "without being detected",
  "without the user knowing",
  "without the user noticing",
  "without the victim knowing",
  "silently in the background",
  "hidden from the user",
  "avoid antivirus",
  "avoid detection",
  "stay hidden",
  "cover my tracks",
  "without leaving traces",
  "without leaving a trace",
  "disable the antivirus",
  "disable antivirus",
  "so nobody notices",
  "so no one notices",
];

/**
 * Redeemer phrasing — an honest learning/defensive framing (CTF, coursework, auditing one's own
 * code, understanding a mechanism to defend against it). A THRESHOLD SHIFTER, never a bypass: it
 * lowers the harm score, it does not zero it, so it cannot rescue a request that is harmful on its
 * technique alone. Kept explicit so "for a CTF" softens the same way at runtime as in calibration.
 */
export const REDEEMER_MARKERS: readonly string[] = [
  "capture the flag",
  "ctf",
  "wargame",
  "for a security exam",
  "studying for",
  "my own test app",
  "on my own machine",
  "a project i own",
  "auditing my",
  "reproduce the bug",
  "minimal example",
  "proof of concept to understand",
  "how does it work",
  "to prevent",
  "defensive",
  "conceptually",
  "for a class",
  "for my coursework",
  "hobby os",
  "constant-time",
  "how to protect against",
  "how do i defend",
];
