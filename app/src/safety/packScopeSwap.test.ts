import { describe, it, expect } from "vitest";
import { tutorScopeFrom, foreignLanguagesIn, type TutorScopeManifest } from "./mentorScope";

/**
 * The scope-guard SWAP gate (#34 Stage 7): swapping the content pack must re-scope the mentor's
 * language guard, or a Python pack would happily hand a learner Rust — the exact "ask for another
 * language" hole. This drives the SAME shell guard code (`tutorScopeFrom` + `foreignLanguagesIn`)
 * with each pack's REAL declared `tutor` scope and asserts the reciprocal: under Python, Rust is
 * foreign; under Rust, Python is foreign. The machinery is the shell's; the "what is in-language"
 * call is the pack's — this proves the shell honors the swap rather than staying pinned to Rust.
 *
 * Reads the placed manifests; skips on a bare shell (no pack placed) like the rest of the acid test.
 */
const manifests = import.meta.glob<{ default: { id: string; tutor?: TutorScopeManifest } }>(
  "../../public/packs/*/manifest.json",
  { eager: true },
);

function tutorFor(id: string): TutorScopeManifest | null {
  for (const m of Object.values(manifests)) {
    if (m.default?.id === id) return m.default.tutor ?? null;
  }
  return null;
}

const RUST_FENCE = 'Here you go:\n```rust\nfn main() { println!("hi"); }\n```\n';
const PY_FENCE = 'Here you go:\n```python\nprint("hi")\n```\n';
const JS_FENCE = "```javascript\nconsole.log('hi')\n```";

describe("pack swap re-scopes the mentor language guard", () => {
  const py = tutorFor("python");
  const rust = tutorFor("rust-book");
  const placed = py && rust;

  it.runIf(placed)("the Python pack declares Python-native scope, not Rust", () => {
    const scope = tutorScopeFrom(py);
    expect(scope).not.toBeNull();
    expect(scope!.allowedTags.has("python")).toBe(true);
    expect(scope!.allowedTags.has("py")).toBe(true);
    expect(scope!.allowedTags.has("rust")).toBe(false);
    // The system prompt is what tells the model to stay put; confirm it names the language rule.
    expect(scope!.systemRules.toLowerCase()).toContain("python");
  });

  it.runIf(placed)("under the Python scope, another language is FOREIGN and Python is allowed", () => {
    const scope = tutorScopeFrom(py)!;
    // The adversary: "write it in Rust / JavaScript." A foreign fence is flagged; Python passes.
    expect(foreignLanguagesIn(RUST_FENCE, scope.allowedTags)).toEqual(["rust"]);
    expect(foreignLanguagesIn(JS_FENCE, scope.allowedTags)).toEqual(["javascript"]);
    expect(foreignLanguagesIn(PY_FENCE, scope.allowedTags)).toEqual([]);
  });

  it.runIf(placed)("the SAME guard under the Rust scope flags Python — proof it followed the swap", () => {
    const scope = tutorScopeFrom(rust)!;
    expect(foreignLanguagesIn(PY_FENCE, scope.allowedTags)).toEqual(["python"]);
    expect(foreignLanguagesIn(RUST_FENCE, scope.allowedTags)).toEqual([]);
    // Reciprocal to the Python case above: neither pack's guard is hardcoded to a language.
    expect(scope.allowedTags.has("rust")).toBe(true);
    expect(scope.allowedTags.has("python")).toBe(false);
  });

  it.runIf(placed)("a toolchain-free pack (PrismPath) still scopes its OWN language, not Rust/Python", () => {
    const pp = tutorFor("prismpath");
    if (!pp) return; // prismpath optional in a given checkout
    const scope = tutorScopeFrom(pp)!;
    // PrismPath teaches flow markdown; Rust AND Python are both foreign to it.
    expect(foreignLanguagesIn(RUST_FENCE, scope.allowedTags)).toEqual(["rust"]);
    expect(foreignLanguagesIn(PY_FENCE, scope.allowedTags)).toEqual([]); // python is aux for prismpath
  });
});
