import { describe, expect, it } from "vitest";
import { copyText, stripPrompts } from "./copyCode";

describe("copying an interactive example", () => {
  it("keeps the prompted lines without their prompts and leaves out the output", () => {
    const shown = [
      ">>> week = {'W41': 3}",
      ">>> for k in week:",
      "...     print(k)",
      "...",
      "W41",
      ">>> len(week)",
      "1",
    ].join("\n");
    expect(stripPrompts(shown)).toBe(
      ["week = {'W41': 3}", "for k in week:", "    print(k)", "", "len(week)"].join("\n"),
    );
  });

  it("copies a block without prompts as it is", () => {
    const code = "def total(units):\n    return sum(units)\n";
    expect(stripPrompts(code)).toBe(code);
    // An ellipsis in ordinary code is not a prompt.
    expect(stripPrompts("x = ...\n")).toBe("x = ...\n");
  });
});

describe("what a selection in the reading copies", () => {
  it("leaves the browser alone for prose", () => {
    expect(copyText([{ kind: "prose", text: "A dict maps keys." }])).toBeNull();
  });

  it("copies an example and not the output block after it", () => {
    expect(
      copyText([
        { kind: "prose", text: "Run it:" },
        { kind: "code", text: "print(sum([2, 3]))\n" },
        { kind: "output", text: "5\n" },
      ]),
    ).toBe("Run it:\nprint(sum([2, 3]))");
  });

  it("strips prompts inside a mixed selection, and copies an output block selected alone as it is", () => {
    expect(copyText([{ kind: "code", text: ">>> 2 + 3\n5" }])).toBe("2 + 3");
    expect(copyText([{ kind: "output", text: "5\n" }])).toBeNull();
  });
});
