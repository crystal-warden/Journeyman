import { describe, it, expect } from "vitest";
import { codeLanguageOf, speakLine, speakableCode, speakableLines } from "./speakableCode";

/**
 * The narration is the accessible content, so it is tested as content: what does a listener
 * actually hear?
 *
 * The bar these tests hold is "would this sentence teach someone Rust" — not "does the function
 * return a string". A narration that is technically produced but incomprehensible has failed.
 */

describe("structure is spoken as meaning, not as punctuation names", () => {
  it("narrates a hello-world the way a person would read it aloud", () => {
    const spoken = speakLine(`    println!("Hello, world!");`, "Rust");
    // The macro is announced as a macro; the string keeps its own punctuation intact.
    expect(spoken).toBe(`println macro open paren "Hello, world!" close paren ;`);
    // What a screen reader would otherwise have said — the thing this replaces.
    expect(spoken).not.toContain("exclamation");
  });

  it("speaks a function signature's arrow as what it means", () => {
    expect(speakLine("fn area(w: u32, h: u32) -> u32 {", "Rust")).toBe(
      "fn area open paren w: u32, h: u32 close paren returns u32 block begins",
    );
  });

  it("names references and mutability, which are the point of the language", () => {
    // `&mut` is the single most important distinction in Rust; "ampersand m u t" conveys none of it.
    expect(speakLine("let r = &mut count;", "Rust")).toBe("let r = mutable reference to count;");
  });

  it("speaks the try operator rather than asking a question", () => {
    expect(speakLine("let f = File::open(path)?;", "Rust")).toBe(
      "let f = File scope open open paren path close paren try operator;",
    );
  });

  it("announces comments as comments", () => {
    expect(speakLine("// take ownership here", "Rust")).toBe("comment: take ownership here");
  });

  it("describes blocks instead of naming braces", () => {
    expect(speakLine("}", "Rust")).toBe("block ends");
    expect(speakLine("impl Shape {", "Rust")).toBe("impl Shape block begins");
  });

  it("leaves identifiers exactly as written, because the learner must type them", () => {
    // No word-splitting of snake_case: hearing "into iter" when the code says `into_iter` would
    // teach the wrong spelling.
    expect(speakLine("let v = items.into_iter();", "Rust")).toContain("into_iter");
  });
});

describe("string and char literals are protected", () => {
  it("does not expand punctuation inside a string", () => {
    // The prose inside a literal is content, not syntax. Expanding it would mangle the message the
    // learner is supposed to hear.
    const spoken = speakLine(`let msg = "a (b) -> c";`, "Rust");
    expect(spoken).toContain(`"a (b) -> c"`);
    expect(spoken).not.toContain("open paren b");
    expect(spoken).not.toContain("returns c");
  });

  it("handles escaped quotes without losing the rest of the line", () => {
    const spoken = speakLine(`println!("say \\"hi\\"");`, "Rust");
    expect(spoken).toContain("println macro");
    expect(spoken).toContain("close paren");
  });

  it("keeps a macro name inside a string from being announced as a macro", () => {
    expect(speakLine(`let s = "println!";`, "Rust")).toBe(`let s = "println!";`);
  });
});

describe("a listener is told what they cannot see", () => {
  it("reports nesting depth from indentation", () => {
    const lines = speakableLines("fn main() {\n    if x {\n        go();\n    }\n}", "Rust");
    expect(lines.map((l) => l.depth)).toEqual([0, 1, 2, 1, 0]);
  });

  it("counts tabs as indentation too", () => {
    expect(speakableLines("\t\tlet x = 1;", "Rust")[0].depth).toBe(2);
  });

  it("numbers every line, so a compiler error can be discussed", () => {
    const lines = speakableLines("let a = 1;\nlet b = 2;", "Rust");
    expect(lines.map((l) => l.number)).toEqual([1, 2]);
  });

  it("announces a blank line rather than skipping it silently", () => {
    // Skipping it would shift every subsequent line number away from what the compiler reports.
    expect(speakLine("", "Rust")).toBe("blank line");
    expect(speakableLines("a\n\nb", "Rust")).toHaveLength(3);
  });

  it("opens with the language and length, which a listener cannot glance at", () => {
    const spoken = speakableCode("let x = 1;", "Rust");
    expect(spoken.startsWith("Rust code block, 1 line.")).toBe(true);
    expect(speakableCode("a\nb", "Rust")).toContain("2 lines.");
  });

  it("reads nesting into the narration itself", () => {
    expect(speakableCode("fn f() {\n    go();\n}", "Rust")).toContain("Line 2, indented 1,");
  });
});

describe("the whole-block narration is coherent end to end", () => {
  it("reads a complete function as connected sentences", () => {
    const spoken = speakableCode(["fn add(a: i32, b: i32) -> i32 {", "    a + b", "}"].join("\n"), "Rust");
    expect(spoken).toBe(
      "Rust code block, 3 lines. " +
        "Line 1, fn add open paren a: i32, b: i32 close paren returns i32 block begins. " +
        "Line 2, indented 1, a + b. " +
        "Line 3, block ends.",
    );
  });

  it("normalises CRLF so a Windows-authored chapter narrates identically", () => {
    expect(speakableCode("a\r\nb", "Rust")).toBe(speakableCode("a\nb", "Rust"));
  });
});

describe("the language comes from the active pack's toolchain", () => {
  it("reads the kind, then the binary, and has no default", () => {
    expect(codeLanguageOf({ kind: "python", binary: "python3" })).toBe("Python");
    expect(codeLanguageOf({ kind: "rust", binary: "cargo" })).toBe("Rust");
    // A manifest with some other kind label is still recognised by the binary it runs.
    expect(codeLanguageOf({ kind: "cpython-3.13", binary: "python3.13" })).toBe("Python");
    expect(codeLanguageOf({ kind: "rust-book", binary: "cargo" })).toBe("Rust");
    // No pack, or a language with no rules here: plain code, never Rust by default.
    expect(codeLanguageOf(null)).toBeNull();
    expect(codeLanguageOf({ kind: "go", binary: "go" })).toBeNull();
  });

  it("announces a Python block as Python and a block of unknown language as code", () => {
    expect(speakableCode("x = 1", "Python").startsWith("Python code block, 1 line.")).toBe(true);
    expect(speakableCode("x = 1", null).startsWith("Code block, 1 line.")).toBe(true);
  });
});

describe("Python is read with Python's rules", () => {
  it("speaks power and floor division, which Rust's rules would call a comment", () => {
    expect(speakLine("area = side ** 2", "Python")).toBe("area = side to the power of 2");
    expect(speakLine("nights = hours // 24", "Python")).toBe("nights = hours floor divided by 24");
    expect(speakLine("total **= 2", "Python")).toBe("total to the power of equals 2");
    expect(speakLine("n //= 2", "Python")).toBe("n floor divided by equals 2");
    expect(speakLine("nights = hours // 24", "Python")).not.toContain("comment");
  });

  it("speaks the return annotation and the colon that opens a block", () => {
    expect(speakLine("def area(w: int, h: int) -> int:", "Python")).toBe(
      "def area open paren w: int, h: int close paren returns int block begins",
    );
    expect(speakLine("for line in lines:", "Python")).toBe("for line in lines block begins");
  });

  it("speaks the walrus and the comparisons", () => {
    expect(speakLine("if (n := len(rows)) > 10:", "Python")).toBe(
      "if open paren n walrus assigns len open paren rows close paren close paren > 10 block begins",
    );
    expect(speakLine("ok = a == b", "Python")).toBe("ok = a is equal to b");
    expect(speakLine("bad = a != b", "Python")).toBe("bad = a is not equal to b");
    expect(speakLine("low = a <= b", "Python")).toBe("low = a is less than or equal to b");
  });

  it("announces a # comment, but not a # inside a string", () => {
    expect(speakLine("# count the nights", "Python")).toBe("comment: count the nights");
    expect(speakLine("if late:  # after midnight", "Python")).toBe("if late block begins comment: after midnight");
    expect(speakLine(`tag = "#1"`, "Python")).toBe(`tag = "#1"`);
  });

  it("names a dict's braces instead of calling them a block, and reads no Rust rules", () => {
    expect(speakLine(`rates = {"a": 1}`, "Python")).toBe(`rates = open brace "a": 1 close brace`);
    // A `::` scope is Rust's; in a Python slice it is read as written.
    expect(speakLine("print(x)", "Python")).toBe("print open paren x close paren");
    expect(speakLine("s = items[::2]", "Python")).toBe("s = items open bracket ::2 close bracket");
  });

  it("reads a whole Python function with its nesting", () => {
    expect(speakableCode(["def double(n: int) -> int:", "    return n * 2"].join("\n"), "Python")).toBe(
      "Python code block, 2 lines. " +
        "Line 1, def double open paren n: int close paren returns int block begins. " +
        "Line 2, indented 1, return n * 2.",
    );
  });
});
