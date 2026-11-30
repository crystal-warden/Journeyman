import { describe, it, expect } from "vitest";
import { parseDiagnostics } from "./diagnostics";

describe("parseDiagnostics", () => {
  it("returns an empty array when diagnostics_format is missing or unsupported", () => {
    const output = `error[E0382]: borrow of moved value: \`s\`\n  --> src/main.rs:5:13`;
    expect(parseDiagnostics(output, undefined)).toEqual([]);
    expect(parseDiagnostics(output, null)).toEqual([]);
    expect(parseDiagnostics(output, "gcc")).toEqual([]);
  });

  it("parses one error with a secondary location, keeping only primary location", () => {
    const output = `
error[E0382]: borrow of moved value: \`s\`
  --> src/main.rs:5:13
   |
4  |     let t = s;
   |             - value moved here
5  |     let u = s;
   |             ^ value used here after move
  --> src/main.rs:4:13
   |
4  |     let t = s;
   |             - value moved here
`;
    const diags = parseDiagnostics(output, "rustc");
    expect(diags).toHaveLength(1);
    expect(diags[0]).toEqual({
      file: "src/main.rs",
      line: 5,
      column: 13,
      severity: "error",
      code: "E0382",
      message: "borrow of moved value: `s`",
    });
  });

  it("parses an error plus a warning", () => {
    const output = `
warning: unused variable: \`t\`
 --> src/main.rs:4:9
  |
4 |     let t = s;
  |         ^ help: if this is intentional, prefix it with an underscore: \`_t\`

error[E0382]: borrow of moved value: \`s\`
 --> src/main.rs:5:13
  |
5 |     let u = s;
  |             ^ value used here after move
`;
    const diags = parseDiagnostics(output, "rustc");
    expect(diags).toHaveLength(2);
    expect(diags[0]).toEqual({
      file: "src/main.rs",
      line: 4,
      column: 9,
      severity: "warning",
      message: "unused variable: `t`",
    });
    expect(diags[1]).toEqual({
      file: "src/main.rs",
      line: 5,
      column: 13,
      severity: "error",
      code: "E0382",
      message: "borrow of moved value: `s`",
    });
  });

  it("handles a multi-file case", () => {
    const output = `
error[E0425]: cannot find value \`x\` in this scope
 --> src/lib.rs:10:5

warning: unused import: \`std::fs\`
 --> tests/integration.rs:2:1
`;
    const diags = parseDiagnostics(output, "rustc");
    expect(diags).toHaveLength(2);
    expect(diags[0]).toEqual({
      file: "src/lib.rs",
      line: 10,
      column: 5,
      severity: "error",
      code: "E0425",
      message: "cannot find value `x` in this scope",
    });
    expect(diags[1]).toEqual({
      file: "tests/integration.rs",
      line: 2,
      column: 1,
      severity: "warning",
      message: "unused import: `std::fs`",
    });
  });

  it("recognizes a test or program panic line as an error", () => {
    const output = `
running 1 test
test test_panic ... FAILED

failures:

---- test_panic stdout ----
thread 'main' panicked at src/main.rs:8:5:
explicit panic
`;
    const diags = parseDiagnostics(output, "rustc");
    expect(diags).toHaveLength(1);
    expect(diags[0].file).toBe("src/main.rs");
    expect(diags[0].line).toBe(8);
    expect(diags[0].column).toBe(5);
    expect(diags[0].severity).toBe("error");
    expect(diags[0].message).toContain("explicit panic");
  });

  it("skips summary lines with no location", () => {
    const output = `
error[E0425]: cannot find value \`x\` in this scope
 --> src/main.rs:3:5

error: could not compile \`receive\` (bin "receive") due to 1 previous error
warning: \`receive\` (bin "receive") generated 1 warning
`;
    const diags = parseDiagnostics(output, "rustc");
    expect(diags).toHaveLength(1);
    expect(diags[0].file).toBe("src/main.rs");
  });

  it("normalizes Windows backslash paths", () => {
    const output = `
error[E0425]: cannot find value \`x\` in this scope
 --> src\\foo\\bar.rs:12:8
`;
    const diags = parseDiagnostics(output, "rustc");
    expect(diags).toHaveLength(1);
    expect(diags[0].file).toBe("src/foo/bar.rs");
  });

  it("drops vendored absolute paths and parent relative paths", () => {
    const output = `
error[E0277]: trait bound not satisfied
 --> /home/user/.cargo/registry/src/index.crates.io-6f17d22bba15001f/serde-1.0.0/src/lib.rs:50:1

error[E0277]: trait bound not satisfied
 --> ../vendor/serde/src/lib.rs:20:1

error[E0425]: cannot find value \`x\` in this scope
 --> src/main.rs:10:3
`;
    const diags = parseDiagnostics(output, "rustc");
    expect(diags).toHaveLength(1);
    expect(diags[0].file).toBe("src/main.rs");
  });
});
