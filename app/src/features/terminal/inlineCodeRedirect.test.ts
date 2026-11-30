import { describe, expect, it } from "vitest";
import { inlineCodeRedirect } from "./terminalRunner";

const run = { program: "python", passthrough_args: true, bare_argv: ["-i", "-u", "-q"] };

describe("inlineCodeRedirect", () => {
  it("sends `python -c` to the interactive interpreter or a file", () => {
    const lines = inlineCodeRedirect("python", run, ["-c", "print(1)"]);
    expect(lines?.[0]).toBe("`python -c` is not used in Journeyman.");
    expect(lines?.join(" ")).toContain("type `python` on its own");
    expect(lines?.join(" ")).toContain("`python yourfile.py`");
  });

  it("names the program as the learner typed it", () => {
    expect(inlineCodeRedirect("python3", run, ["-c", "x"])?.[0]).toBe("`python3 -c` is not used in Journeyman.");
  });

  it("leaves files, other flags and commands with leading arguments alone", () => {
    expect(inlineCodeRedirect("python", run, ["main.py"])).toBeNull();
    expect(inlineCodeRedirect("python", run, [])).toBeNull();
    expect(inlineCodeRedirect("python", { ...run, match_args: ["-m", "unittest"] }, ["-c"])).toBeNull();
    expect(inlineCodeRedirect("rustc", { program: "rustc" }, ["-c"])).toBeNull();
  });
});
