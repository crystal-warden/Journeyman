// Single-pass Rust syntax highlighter. Walks the raw code ONCE so injected <span> markup is never
// re-scanned. DO NOT rewrite this as a chain of sequential .replace() calls — a string/comment regex
// then matches the class="hl-*" attributes it just inserted and leaks the markup as visible text in
// the editor. This bug has recurred three times across refactors; highlight.test.ts guards a fourth.

const KEYWORDS = new Set([
  "fn",
  "let",
  "mut",
  "struct",
  "enum",
  "impl",
  "pub",
  "use",
  "mod",
  "match",
  "if",
  "else",
  "loop",
  "while",
  "for",
  "return",
  "true",
  "false",
  "trait",
  "self",
  "move",
  "as",
  "const",
  "ref",
  "in",
  "where",
  "async",
  "await",
  "dyn",
  "break",
  "continue",
]);
const TYPES = new Set([
  "u8",
  "u16",
  "u32",
  "u64",
  "u128",
  "usize",
  "i8",
  "i16",
  "i32",
  "i64",
  "i128",
  "isize",
  "f32",
  "f64",
  "bool",
  "char",
  "String",
  "str",
  "Option",
  "Result",
  "Vec",
  "Box",
  "Rc",
  "Arc",
]);

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// order matters: comment, string, char, macro, ident, number — first match wins per position.
const PATTERN =
  /(\/\/[^\n]*)|("(?:[^"\\]|\\.)*")|('(?:[^'\\]|\\.)')|([A-Za-z_]\w*!)|([A-Za-z_]\w*)|(\d[\d_]*(?:\.\d+)?)/g;

export function highlightRust(code: string): string {
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = PATTERN.exec(code)) !== null) {
    out += esc(code.slice(last, m.index));
    const [full, comment, str, chr, macro, ident, num] = m;
    if (comment) out += `<span class="hl-comment">${esc(comment)}</span>`;
    else if (str) out += `<span class="hl-string">${esc(str)}</span>`;
    else if (chr) out += `<span class="hl-string">${esc(chr)}</span>`;
    else if (macro) out += `<span class="hl-macro">${esc(macro)}</span>`;
    else if (ident)
      out += KEYWORDS.has(ident)
        ? `<span class="hl-keyword">${esc(ident)}</span>`
        : TYPES.has(ident)
          ? `<span class="hl-type">${esc(ident)}</span>`
          : esc(ident);
    else if (num) out += `<span class="hl-number">${esc(num)}</span>`;
    else out += esc(full);
    last = m.index + full.length;
  }
  out += esc(code.slice(last));
  return out;
}
