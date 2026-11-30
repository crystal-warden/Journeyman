import { describe, it, expect } from "vitest";
import { adviseOnUnsafe, blankStringsAndComments, findUnsafe } from "./unsafeAdvisor";

/**
 * The advisor is judged on two things, and the second one is what decides whether it survives
 * contact with users: does it find real `unsafe`, and does it stay quiet otherwise?
 *
 * A scanner that flags the word "unsafe" in a chapter's prose, or in a string, gets switched off in
 * a day — and a switched-off advisor advises nobody. So the false-positive tests here carry as much
 * weight as the detection tests.
 */

describe("finds the unsafe constructs a learner needs to know about", () => {
  it("finds an unsafe block with the line the compiler would name", () => {
    const code = ["fn main() {", "    unsafe {", "        go();", "    }", "}"].join("\n");
    const found = findUnsafe(code);
    expect(found).toHaveLength(1);
    expect(found[0].kind).toBe("unsafe-block");
    expect(found[0].line).toBe(2);
    expect(found[0].excerpt).toBe("unsafe {");
  });

  it("distinguishes the kinds, because they mean different things", () => {
    const code = [
      "unsafe fn raw() {}",
      "unsafe impl Send for X {}",
      "unsafe trait Contract {}",
      "static mut COUNTER: u32 = 0;",
    ].join("\n");
    expect(findUnsafe(code).map((f) => f.kind)).toEqual(["unsafe-fn", "unsafe-impl", "unsafe-trait", "static-mut"]);
  });

  it("reports `unsafe fn` as a function, not as a block", () => {
    // One finding per line: `unsafe fn` also matches nothing else, and a learner told "block" for a
    // function signature would go looking for braces that are not the point.
    const found = findUnsafe("unsafe fn f() { unsafe_helper(); }");
    expect(found).toHaveLength(1);
    expect(found[0].kind).toBe("unsafe-fn");
  });

  it("handles an unsafe extern fn", () => {
    expect(findUnsafe('unsafe extern "C" fn cb() {}')[0].kind).toBe("unsafe-fn");
  });

  it("finds a raw-pointer dereference through a cast", () => {
    expect(findUnsafe("let v = *(p as *const u8);")[0].kind).toBe("raw-deref");
  });

  it("explains every finding in terms a learner can act on", () => {
    for (const f of findUnsafe("unsafe { }\nstatic mut X: u8 = 0;")) {
      // The note is the product here — a line number with no explanation teaches nothing.
      expect(f.note.length).toBeGreaterThan(40);
      expect(f.note).toMatch(/compiler|guarantee|thread|null|race/i);
    }
  });
});

describe("stays quiet when there is nothing to say", () => {
  it("says nothing about ordinary safe code", () => {
    const code = [
      "fn main() {",
      '    println!("Hello, world!");',
      "    let v: Vec<u32> = (0..10).collect();",
      "    for x in &v { dbg!(x); }",
      "}",
    ].join("\n");
    expect(findUnsafe(code)).toEqual([]);
    expect(adviseOnUnsafe(code).summary).toBe("");
  });

  it("ignores the word inside a string literal", () => {
    // The book's own prose says "unsafe" constantly, and mentor replies quote it.
    expect(findUnsafe('let s = "use unsafe { } carefully";')).toEqual([]);
  });

  it("ignores the word inside a line comment", () => {
    expect(findUnsafe("// this is where unsafe { would go")).toEqual([]);
  });

  it("ignores the word inside a nested block comment", () => {
    // Rust block comments nest, so a naive scan for the first `*/` reopens code as comment or
    // vice versa — either way the line numbers after it go wrong.
    const code = "/* outer /* inner unsafe { */ still comment */\nunsafe { }";
    const found = findUnsafe(code);
    expect(found).toHaveLength(1);
    expect(found[0].line).toBe(2);
  });

  it("ignores the word inside a raw string, hashes and all", () => {
    expect(findUnsafe('let s = r#"unsafe { "quoted" }"#;')).toEqual([]);
  });

  it("does not mistake multiplication for a raw dereference", () => {
    // `*` is far more often arithmetic or an ordinary deref; guessing here would be pure noise.
    expect(findUnsafe("let area = w * h;")).toEqual([]);
    expect(findUnsafe("let n = *count;")).toEqual([]);
  });

  it("does not fire on identifiers that merely contain the word", () => {
    expect(findUnsafe("let unsafely_named = 1;\nfn unsafe_helper() {}")).toEqual([]);
  });
});

describe("line numbers survive the blanking pass", () => {
  it("preserves line structure so findings match the compiler's numbering", () => {
    const code = 'let a = "x";\n/* two\n   lines */\nunsafe { }';
    expect(blankStringsAndComments(code).split("\n")).toHaveLength(4);
    expect(findUnsafe(code)[0].line).toBe(4);
  });

  it("keeps a multi-line string from shifting what follows", () => {
    const code = 'let s = "line one\nline two";\nunsafe { }';
    expect(findUnsafe(code)[0].line).toBe(3);
  });
});

describe("the advisory informs; it never blocks", () => {
  it("never reports that it blocks execution", () => {
    // Asserted as a contract, not an implementation detail. Journeyman is assistive and
    // non-consequential: the app informs, the learner decides. Wiring this to a refusal would
    // require deliberately changing the returned type.
    const advice = adviseOnUnsafe("unsafe { }");
    expect(advice.blocksExecution).toBe(false);
    expect(adviseOnUnsafe("fn main() {}").blocksExecution).toBe(false);
  });

  it("states the fact and its meaning, without calling correct code a mistake", () => {
    const advice = adviseOnUnsafe("unsafe { raw(); }", "The mentor's suggestion");
    expect(advice.summary).toContain("The mentor's suggestion");
    expect(advice.summary).toContain("line 1");
    expect(advice.summary).toMatch(/memory-safety guarantees do not apply/);
    // `unsafe` is a chapter of the book, not an error — the wording must not imply wrongdoing.
    expect(advice.summary).not.toMatch(/danger|warning|malicious|forbidden/i);
    // And it should remind the learner that containment is unaffected.
    expect(advice.summary).toContain("sandbox");
  });

  it("pluralises and lists lines so the learner can find each one", () => {
    const advice = adviseOnUnsafe("unsafe { }\nstatic mut X: u8 = 0;");
    expect(advice.summary).toContain("2 unsafe constructs");
    expect(advice.summary).toContain("lines 1, 2");
  });
});
