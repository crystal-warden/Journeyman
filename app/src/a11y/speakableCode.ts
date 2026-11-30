/**
 * Code, rendered for a screen reader, in the active pack's language (Rust or Python; code in any
 * other language gets only the rules every language here shares).
 *
 * THE PROBLEM. This product's *content is code*, and a screen reader reads a code block as
 * punctuation. `fn main() { println!("Hi"); }` becomes
 *
 *   "f n  main  left paren right paren  left brace  println exclamation mark left paren
 *    quote Hi quote right paren semicolon  right brace"
 *
 * — punctuation names in reading order, with no indication of what is a call, what is a block, or
 * where a line ends. For a sighted learner the shape of the code carries most of the meaning; for a
 * blind learner that shape is exactly what is lost. Whole chapters of the Rust Book are unusable
 * this way, which makes this the difference between a product a blind learner can use and one they
 * cannot — not a polish item.
 *
 * WHAT THIS DOES. Produces a linear narration that keeps identifiers verbatim (they are the content)
 * while speaking *structure* in words: line numbers, block boundaries, and the handful of operators
 * whose symbol name tells you nothing and whose meaning tells you everything (Rust's `->`, `::`,
 * `&mut`, `?`, the `!` that marks a macro; Python's `**`, `//`, `:=`, the colon that opens a block).
 *
 * THE LANGUAGE COMES FROM THE PACK. The same characters mean different things: `//` is a Rust
 * comment and Python's floor division, `{` opens a Rust block and a Python dict. The narration
 * therefore takes the language from the active pack's toolchain (`codeLanguageOf`) and has no
 * default: an earlier version defaulted to Rust and no caller passed a language, so every Python
 * block was announced as "Rust code block" and read with Rust's rules.
 *
 * DESIGN RULES, and why:
 *
 *  * **Never invent semantics.** It narrates syntax, not intent — "returns" for `->` because that
 *    is what the arrow IS in a signature, but nothing about what the function does. A tool that
 *    paraphrased code would teach the learner the paraphrase instead of the language.
 *  * **Identifiers and literals pass through untouched.** `snake_case` is left alone rather than
 *    split into words: the learner has to type it, so they must hear it as it is written.
 *  * **Line numbers, always.** They are how a compiler error is discussed ("error on line 7"), and
 *    without them a narration cannot be navigated or referenced.
 *  * **This is an ALTERNATIVE, never a replacement.** The visual block stays exactly as it is. The
 *    narration is offered to assistive technology in parallel, so nothing is taken away from anyone.
 *
 * WHAT IT IS NOT. Not a parser and not a substitute for the editor — the editable textarea already
 * exposes raw source, which is correct there, because someone editing code needs the characters,
 * not a description of them. This is for READ-ONLY blocks: chapters, worked examples, mentor
 * replies.
 */
import type { ToolchainManifest } from "../flows/toolchain";

/** The languages the narration has rules for; null is code in any other language, or no pack at all. */
export type CodeLanguage = "Rust" | "Python" | null;

/**
 * The language of the active pack's code, from its toolchain: the `kind` label first ("rust",
 * "python"), then the binary the sandbox runs (`cargo` or `rustc`, `python3`), for a manifest whose
 * kind is some other label.
 */
export function codeLanguageOf(toolchain: ToolchainManifest | null | undefined): CodeLanguage {
  if (!toolchain) return null;
  const kind = (toolchain.kind ?? "").toLowerCase();
  if (kind === "rust") return "Rust";
  if (kind === "python") return "Python";
  const binary = (toolchain.binary ?? "").toLowerCase().split(/[\\/]/).pop() ?? "";
  if (/^(cargo|rustc)(\.exe)?$/.test(binary)) return "Rust";
  if (/^python[\d.]*(\.exe)?$/.test(binary)) return "Python";
  return null;
}

/** Private-use codepoint used to fence off string literals during expansion. Never in real source. */
const SENTINEL = "";

/** Operators every language here shares, spoken as meaning rather than as symbol names. */
const SHARED_OPERATORS: [string, string][] = [
  ["==", " is equal to "],
  ["!=", " is not equal to "],
  ["<=", " is less than or equal to "],
  [">=", " is greater than or equal to "],
  ["+=", " plus equals "],
  ["-=", " minus equals "],
];

/** Rust's operators. Longest first: `::` must win over `:`, `=>` over `=`, `&mut` over `&`. */
const RUST_OPERATORS: [string, string][] = [
  ["&mut ", "mutable reference to "],
  ["->", " returns "],
  ["=>", " match arm gives "],
  ["::", " scope "],
  ...SHARED_OPERATORS,
  ["&&", " and "],
  ["||", " or "],
];

/**
 * Python's operators. Longest first: `**=` before `**`, `//=` before `//`, both before `*=` and
 * `/=`, and `:=` before the block colon. Python's `and`, `or` and `not` are words already.
 */
const PYTHON_OPERATORS: [string, string][] = [
  ["**=", " to the power of equals "],
  ["//=", " floor divided by equals "],
  ["**", " to the power of "],
  ["//", " floor divided by "],
  ["->", " returns "],
  [":=", " walrus assigns "],
  ["*=", " times equals "],
  ["/=", " divided by equals "],
  ...SHARED_OPERATORS,
];

/**
 * Speak the punctuation that carries structure; leave the rest to be read normally.
 *
 * `;` and `,` are deliberately NOT expanded: screen readers already pause on them, and "semicolon"
 * after every statement is the noise this function exists to remove.
 */
const PUNCTUATION: [string, string][] = [
  ["(", " open paren "],
  [")", " close paren "],
  ["[", " open bracket "],
  ["]", " close bracket "],
];

/** A `!` directly after an identifier marks a Rust macro — `println!` is not "println exclamation". */
function speakMacros(line: string): string {
  return line.replace(/\b([a-z_][a-z0-9_]*)!/gi, "$1 macro");
}

/** `?` at the end of an expression is Rust's try operator, not a question. */
function speakTry(line: string): string {
  return line.replace(/\?(?=\s*[;,)\]]|\s*$)/g, " try operator");
}

/** A single line of code, narrated. Exported for the per-line rendering in the panel. */
export function speakLine(line: string, language: CodeLanguage): string {
  let out = line.trim();
  if (!out) return "blank line";

  // Protect string and char literals: their contents are prose, and expanding punctuation inside
  // them would mangle the very text the learner is meant to hear (`"Hello, world!"` must not become
  // `"Hello, world macro"`).
  // Literals are swapped for a sentinel-wrapped index while punctuation is expanded, then restored.
  // The sentinel is a Unicode PRIVATE USE character: it cannot occur in real source, so it can never
  // collide with real code the way a space or a common symbol could. (An earlier version used a
  // literal NUL by accident — it happened to work, and eslint's no-control-regex was right to
  // object to a sentinel nobody had chosen on purpose.)
  const literals: string[] = [];
  out = out.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, (m) => {
    literals.push(m);
    return `${SENTINEL}${literals.length - 1}${SENTINEL}`;
  });

  // A Python comment runs from `#` to the end of the line (a `#` inside a string is already fenced
  // off). It is split off first, so its prose is not read as operators and a block-opening colon
  // before it is still found at the end of the code.
  let comment: string | null = null;
  if (language === "Python") {
    const hash = out.indexOf("#");
    if (hash >= 0) {
      comment = out.slice(hash + 1).trim();
      out = out.slice(0, hash).trimEnd();
    }
  }

  if (language === "Rust") {
    out = speakMacros(out);
    out = speakTry(out);
  }
  const operators = language === "Rust" ? RUST_OPERATORS : language === "Python" ? PYTHON_OPERATORS : SHARED_OPERATORS;
  for (const [sym, words] of operators) out = out.split(sym).join(words);
  for (const [sym, words] of PUNCTUATION) out = out.split(sym).join(words);

  if (language === "Rust") {
    // Comments read as prose, announced so they are not mistaken for code.
    out = out.replace(/\/\/\s*/g, " comment: ");
    // Braces describe the block rather than naming a symbol.
    out = out.replace(/\{/g, " block begins ").replace(/\}/g, " block ends ");
  } else {
    // Outside Rust a brace is a dict, a set or an object, not a block, so it is named. Python's
    // block is opened by the colon that ends a `def`, `if`, `for` or `class` line, and closed by the
    // indentation that the depth already reports.
    out = out.replace(/\{/g, " open brace ").replace(/\}/g, " close brace ");
    if (language === "Python") out = out.replace(/:\s*$/, " block begins");
  }
  if (comment !== null) out = `${out} comment: ${comment}`;

  out = out.replace(
    // NB `\\d` — inside a template literal a single backslash-d would collapse to "d".
    new RegExp(`${SENTINEL}(\\d+)${SENTINEL}`, "g"),
    (_, i) => literals[Number(i)],
  );
  return out.replace(/\s+/g, " ").trim();
}

export interface SpokenLine {
  number: number;
  /** The narration for this line. */
  text: string;
  /** Leading indentation in levels of 4 spaces (or tabs), announced as nesting depth. */
  depth: number;
}

/**
 * Narrate a code block, line by line.
 *
 * Indentation is reported as a depth rather than read as whitespace: "indented 2" tells a listener
 * about nesting, which is structural information a sighted reader gets from the left margin for
 * free and a listener otherwise never receives at all.
 */
export function speakableLines(code: string, language: CodeLanguage): SpokenLine[] {
  return code
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((raw, i) => {
      const leading = raw.match(/^[\t ]*/)?.[0] ?? "";
      const spaces = leading.replace(/\t/g, "    ").length;
      return {
        number: i + 1,
        text: speakLine(raw, language),
        depth: Math.floor(spaces / 4),
      };
    });
}

/**
 * One narration string for a whole block — what a live region or an `aria-label` receives.
 *
 * `language` is announced first because a listener needs to know what they are about to hear; the
 * line count because a listener cannot see how long the block is and deserves to know before it
 * starts, the way a sighted reader can glance at it.
 */
export function speakableCode(code: string, language: CodeLanguage): string {
  const lines = speakableLines(code, language);
  const kind = language ? `${language} code block` : "Code block";
  const head = `${kind}, ${lines.length} ${lines.length === 1 ? "line" : "lines"}.`;
  const body = lines.map((l) => {
    const indent = l.depth > 0 ? `indented ${l.depth}, ` : "";
    return `Line ${l.number}, ${indent}${l.text}.`;
  });
  return [head, ...body].join(" ");
}
