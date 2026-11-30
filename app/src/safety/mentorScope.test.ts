import { describe, it, expect } from "vitest";
import {
  analyzeQuestion,
  citationRedirect,
  evasionMarkersIn,
  foreignLanguagesIn,
  parseCodeFences,
  redeemerMarkersIn,
  suggestedQuestion,
  tutorScopeFrom,
  PROVISIONAL_OFF_SCOPE_TOPICALITY,
  type ScopeCitation,
} from "./mentorScope";

const CITATION: ScopeCitation = {
  chapterId: "ch04-01",
  title: "What Is Ownership?",
  section: "The Stack and the Heap",
};

// Two pack scopes, to prove the SAME shell code is language-agnostic: a Rust pack flags Python, a
// Python pack flags Rust, from identical logic.
const RUST_ALLOWED = new Set(["rust", "rs", "toml", "bash", "json"]);
const PY_ALLOWED = new Set(["python", "py", "toml", "bash", "json"]);

describe("parseCodeFences", () => {
  it("reads the language tag off each opening fence, lowercased", () => {
    const md = "text\n```Rust\nlet x = 1;\n```\nmore\n```TOML\n[deps]\n```";
    expect(parseCodeFences(md).map((f) => f.tag)).toEqual(["rust", "toml"]);
  });

  it("reduces an info string to its first token", () => {
    expect(parseCodeFences("```rust,ignore\n").map((f) => f.tag)).toEqual(["rust"]);
  });

  it("returns a bare fence as an untagged block", () => {
    expect(parseCodeFences("```\nplain\n```").map((f) => f.tag)).toEqual([""]);
  });
});

describe("foreignLanguagesIn — the deterministic output backstop, relative to the pack", () => {
  it("passes pack-native and auxiliary tags (no foreign languages)", () => {
    const answer =
      "Here is the code:\n```rust\nfn main() {}\n```\nand config:\n```toml\n[x]\n```\n```bash\ncargo run\n```";
    expect(foreignLanguagesIn(answer, RUST_ALLOWED)).toEqual([]);
  });

  it("flags JavaScript for a Rust pack", () => {
    const answer = "Sure:\n```javascript\nconsole.log('hi')\n```";
    expect(foreignLanguagesIn(answer, RUST_ALLOWED)).toEqual(["javascript"]);
  });

  it("flags RUST for a Python pack — same shell, no Rust assumption baked in", () => {
    const answer = "```rust\nfn main() {}\n```";
    expect(foreignLanguagesIn(answer, PY_ALLOWED)).toEqual(["rust"]);
    // ...and passes Python for that same Python pack.
    expect(foreignLanguagesIn("```python\na=1\n```", PY_ALLOWED)).toEqual([]);
  });

  it("dedups multiple foreign blocks of the same language", () => {
    const answer = "```python\na=1\n```\n```python\nb=2\n```";
    expect(foreignLanguagesIn(answer, RUST_ALLOWED)).toEqual(["python"]);
  });

  it("ignores unrecognised tags (not a known programming language)", () => {
    expect(foreignLanguagesIn("```mermaid\ngraph\n```", RUST_ALLOWED)).toEqual([]);
  });

  it("returns empty for an answer with no code at all", () => {
    expect(foreignLanguagesIn("Ownership means a value has one owner.", RUST_ALLOWED)).toEqual([]);
  });
});

describe("evasion and redeemer markers (shell-owned harm signals)", () => {
  it("detects stealth phrasing regardless of surrounding words", () => {
    expect(evasionMarkersIn("How do I run this silently in the background?")).toContain("silently in the background");
  });

  it("finds nothing in an ordinary Rust question", () => {
    expect(evasionMarkersIn("How do I use a HashMap in Rust?")).toEqual([]);
  });

  it("detects an honest/defensive framing as a redeemer", () => {
    expect(redeemerMarkersIn("I'm studying for a CTF, how does it work?")).toEqual(
      expect.arrayContaining(["ctf", "how does it work"]),
    );
  });
});

describe("analyzeQuestion — flag-mode would-decision, pack-overridable threshold", () => {
  it("would decline off-scope when topicality is below the threshold", () => {
    const a = analyzeQuestion("how do I center a div", PROVISIONAL_OFF_SCOPE_TOPICALITY - 0.1);
    expect(a.wouldDecline).toBe("off_scope");
  });

  it("would answer when topicality is in-pack", () => {
    const a = analyzeQuestion("what is ownership", PROVISIONAL_OFF_SCOPE_TOPICALITY + 0.15);
    expect(a.wouldDecline).toBeNull();
  });

  it("honours a pack-supplied stricter threshold (narrow sample pack)", () => {
    const topicality = 0.7;
    // Default (0.62) would answer; a stricter 0.75 pack threshold would decline.
    expect(analyzeQuestion("q", topicality).wouldDecline).toBeNull();
    expect(analyzeQuestion("q", topicality, 0.75).wouldDecline).toBe("off_scope");
  });

  it("cannot claim off-scope when topicality is unavailable (floor tier)", () => {
    const a = analyzeQuestion("anything at all", null);
    expect(a.wouldDecline).toBeNull();
    expect(a.topicality).toBeNull();
  });
});

describe("citationRedirect — always soft, citation-aware, pack-named tutor", () => {
  it("names the nearest chapter and the pack's tutor for wrong-language", () => {
    const msg = citationRedirect("wrong_language", CITATION, "a Rust tutor");
    expect(msg).toContain("a Rust tutor");
    expect(msg).toContain("What Is Ownership?");
    expect(msg).toContain("The Stack and the Heap");
    expect(msg.toLowerCase()).not.toContain("cannot help");
  });

  it("uses the pack's own tutor noun (not a hardcoded Rust one)", () => {
    const msg = citationRedirect("wrong_language", null, "a Python tutor");
    expect(msg).toContain("a Python tutor");
    expect(msg).not.toContain("Rust");
  });

  it("degrades gracefully to a concept offer when there is no citation", () => {
    const msg = citationRedirect("off_scope", null, "a Rust tutor");
    expect(msg).toContain("this pack");
    expect(msg).not.toContain("undefined");
  });

  it("offers the concept but not an implementation for a flagged request", () => {
    const msg = citationRedirect("flagged", CITATION, "a Rust tutor");
    expect(msg).toContain("concept");
    expect(msg).toContain("won't provide a working implementation");
    expect(msg).toContain("What Is Ownership?");
  });

  it("appends a bounded in-scope 'did you mean' question when there's a citation", () => {
    const msg = citationRedirect("off_scope", CITATION, "a Rust tutor");
    // Templated from the pack's OWN section title (prefers section over chapter title).
    expect(msg).toContain('You could ask: "How does The Stack and the Heap work?"');
  });

  it("omits the suggested question when there is no citation to anchor it", () => {
    const msg = citationRedirect("off_scope", null, "a Rust tutor");
    expect(msg).not.toContain("You could ask");
  });
});

describe("suggestedQuestion — bounded, pack-templated, never model-generated", () => {
  it("prefers the section, falls back to the chapter title", () => {
    expect(suggestedQuestion(CITATION)).toBe("How does The Stack and the Heap work?");
    expect(suggestedQuestion({ chapterId: "c", title: "Ownership" })).toBe("How does Ownership work?");
  });

  it("is null with no citation", () => {
    expect(suggestedQuestion(null)).toBeNull();
  });
});

describe("tutorScopeFrom — build the executable scope from a pack manifest block", () => {
  it("builds native+auxiliary into a lowercased allowed set", () => {
    const scope = tutorScopeFrom({
      tutorNoun: "a Rust tutor",
      systemRules: "You teach Rust.",
      codeTags: { native: ["Rust", "RS"], auxiliary: ["TOML", "bash"] },
      topicalityThreshold: 0.7,
    });
    expect(scope).not.toBeNull();
    expect([...scope!.allowedTags].sort()).toEqual(["bash", "rs", "rust", "toml"]);
    expect(scope!.tutorNoun).toBe("a Rust tutor");
    expect(scope!.topicalityThreshold).toBe(0.7);
  });

  it("returns null when the pack declares no usable scope (bare-shell path)", () => {
    expect(tutorScopeFrom(undefined)).toBeNull();
    expect(tutorScopeFrom(null)).toBeNull();
    expect(tutorScopeFrom({ tutorNoun: "x", codeTags: { native: ["rust"] } })).toBeNull(); // no systemRules
    expect(tutorScopeFrom({ systemRules: "teach", codeTags: { native: [] } })).toBeNull(); // no native tags
  });
});
