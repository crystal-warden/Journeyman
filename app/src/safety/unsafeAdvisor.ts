/**
 * Flag `unsafe` Rust before the learner runs it — advisory, not a control.
 *
 * WHAT THIS IS AND IS NOT, stated first because "unsafe code scanner" reads like a security control
 * and this one is not:
 *
 *   * It does **not** contain anything. The sandbox does that — bwrap namespaces, a seccomp
 *     syscall deny-list, rlimits, a wall clock (see `src-tauri/SANDBOX.md`). Arbitrary `unsafe` code
 *     was already confined before this file existed, and remains exactly as confined after it.
 *   * It does **not** block execution. Journeyman's posture is assistive and non-consequential: the
 *     app informs, the learner decides. A tutor that refuses to run your code because it contains
 *     the keyword the chapter is teaching would be worse than useless.
 *   * Its actual value is that **the AI mentor can hand a learner `unsafe` and today nothing says
 *     so.** A learner four chapters into the book does not yet know that `unsafe` suspends the
 *     guarantees the whole language is built on, and generated code carries no marker. This makes
 *     that visible at the moment it matters — before the learner adopts it.
 *
 * So it is pedagogy with a safety flavour, and the honest framing belongs here rather than in a
 * release note. `SANDBOX.md` remains the document that describes containment.
 *
 * WHY IT IS NOT A PARSER. Rust's grammar is large and this needs one keyword in context. A parser
 * (or a `rustc` invocation) would be slower, heavier, and no more useful for the question "does this
 * snippet contain unsafe, and where". The cost is that string/comment context has to be tracked by
 * hand, which IS done — `unsafe` inside a string literal or a comment is not a finding, and a tool
 * that cried wolf on the word appearing in prose would be switched off within a day.
 */

export type UnsafeKind = "unsafe-block" | "unsafe-fn" | "unsafe-impl" | "unsafe-trait" | "raw-deref" | "static-mut";

export interface UnsafeFinding {
  kind: UnsafeKind;
  /** 1-based, matching what the compiler reports. */
  line: number;
  /** The line's source, trimmed — enough to show the learner what was found. */
  excerpt: string;
  /** What this construct means, in a sentence a learner four chapters in can use. */
  note: string;
}

const NOTES: Record<UnsafeKind, string> = {
  "unsafe-block":
    "An `unsafe` block. Inside it the compiler stops checking the memory-safety rules — you are " +
    "promising they hold. Everything Rust guarantees elsewhere is your responsibility here.",
  "unsafe-fn":
    "An `unsafe fn`. Callers must wrap the call in `unsafe`, because calling it incorrectly can " +
    "break memory safety. The function's documentation should say what a caller must guarantee.",
  "unsafe-impl":
    "An `unsafe impl`. You are asserting to the compiler that this type satisfies a contract it " +
    "cannot verify — usually `Send` or `Sync`, i.e. a claim about thread safety.",
  "unsafe-trait": "An `unsafe trait`. Implementing it requires upholding guarantees the compiler cannot check.",
  "raw-deref":
    "A raw pointer dereference. Unlike a reference, a raw pointer may be null, dangling, or " +
    "misaligned — nothing has checked it for you.",
  "static-mut":
    "A mutable `static`. It is shared across every thread with no synchronisation, so reading or " +
    "writing it is a data race unless you prevent one yourself.",
};

const keep = (c: string) => (c === "\n" ? "\n" : " ");

function handleLineComment(code: string, i: number, out: string[]): number {
  while (i < code.length && code[i] !== "\n") {
    out.push(keep(code[i++]));
  }
  return i;
}

function handleBlockComment(code: string, i: number, out: string[]): number {
  let depth = 0;
  while (i < code.length) {
    if (code[i] === "/" && code[i + 1] === "*") {
      depth++;
      out.push("  ");
      i += 2;
    } else if (code[i] === "*" && code[i + 1] === "/") {
      depth--;
      out.push("  ");
      i += 2;
      if (depth === 0) break;
    } else {
      out.push(keep(code[i++]));
    }
  }
  return i;
}

function handleRawString(code: string, i: number, out: string[]): number {
  const m = code.slice(i).match(/^[rb]+(#*)"/);
  if (!m) return -1;
  const hashes = m[1];
  const close = `"${hashes}`;
  const start = i + m[0].length;
  const end = code.indexOf(close, start);
  const stop = end < 0 ? code.length : end + close.length;
  for (let k = i; k < stop; k++) out.push(keep(code[k]));
  return stop;
}

function handleOrdinaryString(code: string, i: number, out: string[]): number {
  const quote = code[i];
  out.push(" ");
  i++;
  while (i < code.length) {
    if (code[i] === "\\") {
      out.push("  ");
      i += 2;
      continue;
    }
    if (code[i] === quote) {
      out.push(" ");
      i++;
      break;
    }
    out.push(keep(code[i++]));
  }
  return i;
}

/**
 * Strip strings and comments, preserving line structure.
 *
 * Replacing them with spaces rather than deleting them keeps every subsequent line number and column
 * intact — a finding reported on the wrong line is worse than no finding, because the learner goes
 * looking and loses trust in the tool.
 */
export function blankStringsAndComments(code: string): string {
  const out: string[] = [];
  let i = 0;
  const n = code.length;

  while (i < n) {
    const c = code[i];
    const next = code[i + 1];

    // Line comment
    if (c === "/" && next === "/") {
      i = handleLineComment(code, i, out);
      continue;
    }
    // Block comment — Rust's nest, so depth is tracked.
    if (c === "/" && next === "*") {
      i = handleBlockComment(code, i, out);
      continue;
    }
    // Raw string: r"…", r#"…"#, r##"…"##
    if ((c === "r" || c === "b") && (next === '"' || next === "#")) {
      const nextI = handleRawString(code, i, out);
      if (nextI !== -1) {
        i = nextI;
        continue;
      }
    }
    // Ordinary string or char literal
    if (c === '"' || c === "'") {
      i = handleOrdinaryString(code, i, out);
      continue;
    }
    out.push(c);
    i++;
  }
  return out.join("");
}

/** Patterns evaluated against code with strings and comments blanked out. */
const PATTERNS: [UnsafeKind, RegExp][] = [
  // `unsafe impl`/`trait`/`fn` before the bare block, so the more specific kind wins the line.
  ["unsafe-impl", /\bunsafe\s+impl\b/],
  ["unsafe-trait", /\bunsafe\s+trait\b/],
  // NB the ABI string is already blanked to whitespace by `blankStringsAndComments`, so the pattern
  // must match `unsafe extern      fn`, not `unsafe extern "C" fn`. Matching the pre-blanked form
  // was the bug this comment replaces — patterns here see CLEANED source, never the original.
  ["unsafe-fn", /\bunsafe\s+(?:extern\s+)?fn\b/],
  ["unsafe-block", /\bunsafe\s*\{/],
  ["static-mut", /\bstatic\s+mut\b/],
  // A deref of a raw-pointer-typed name, or of a cast to one. Deliberately narrow: `*x` alone is
  // usually multiplication or an ordinary deref, and guessing would produce noise.
  ["raw-deref", /\*\s*\(\s*\w+\s+as\s+\*(?:const|mut)\s/],
];

/**
 * Every `unsafe` construct in a snippet, with a line number and an explanation.
 *
 * Findings are ordered by line so the list reads in the same order as the code.
 */
export function findUnsafe(code: string): UnsafeFinding[] {
  const cleaned = blankStringsAndComments(code);
  const lines = cleaned.split("\n");
  const findings: UnsafeFinding[] = [];
  const rawLines = code.split("\n");

  lines.forEach((line, idx) => {
    for (const [kind, re] of PATTERNS) {
      if (re.test(line)) {
        findings.push({
          kind,
          line: idx + 1,
          excerpt: (rawLines[idx] ?? "").trim(),
          note: NOTES[kind],
        });
        // One finding per line: a line containing `unsafe fn` should not also report the block.
        break;
      }
    }
  });
  return findings;
}

export interface UnsafeAdvice {
  findings: UnsafeFinding[];
  /** A one-line summary for the UI. Empty when there is nothing to say. */
  summary: string;
  /**
   * Always false. Present as a named field so the non-blocking posture is explicit in the type
   * rather than implied by the absence of a mechanism — nobody can wire this to a refusal without
   * deliberately changing what it returns.
   */
  blocksExecution: false;
}

/** The advisory for a snippet, with wording that informs rather than warns someone off. */
export function adviseOnUnsafe(code: string, source = "this code"): UnsafeAdvice {
  const findings = findUnsafe(code);
  if (findings.length === 0) {
    return { findings, summary: "", blocksExecution: false };
  }
  const kinds = [...new Set(findings.map((f) => f.kind))];
  const where = findings.map((f) => f.line).join(", ");
  const noun = findings.length === 1 ? "construct" : "constructs";
  return {
    findings,
    // Deliberately not "warning" or "danger": the code may be entirely correct, and `unsafe` is a
    // chapter of the book, not a mistake. It states the fact and what the fact means.
    summary:
      `${source} uses ${findings.length} unsafe ${noun} (${kinds.join(", ")}) on ` +
      `line${findings.length === 1 ? "" : "s"} ${where}. Rust's memory-safety guarantees do not ` +
      `apply inside them — it still runs in the sandbox, and it is worth understanding before you keep it.`,
    blocksExecution: false,
  };
}
