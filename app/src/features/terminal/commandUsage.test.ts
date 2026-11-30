import { describe, expect, it } from "vitest";
import { commandUsage } from "./terminalRunner";

describe("commandUsage", () => {
  it("lists a command with its own program as it is typed", () => {
    expect(
      commandUsage("python", {
        name: "test",
        program: "python",
        match_args: ["-m", "unittest"],
        passthrough_args: true,
      }),
    ).toEqual(["  python -m unittest [ARGS]"]);
    expect(
      commandUsage("python", { name: "run", program: "python", passthrough_args: true, bare_argv: ["-i", "-u", "-q"] }),
    ).toEqual(["  python [ARGS]", "  python  - on its own: the interactive interpreter (exit() or Ctrl+D to leave)"]);
  });

  it("keeps a binary's subcommand as binary and name", () => {
    expect(commandUsage("prismpath", { name: "verify" })).toEqual(["  prismpath verify"]);
  });
});
