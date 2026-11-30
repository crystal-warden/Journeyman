import { describe, expect, it } from "vitest";
import {
  executeFallbackCommand,
  executeWalkthroughAndSpecial,
  PORTFOLIO_UNAVAILABLE,
  type TerminalRunnerContext,
} from "./terminalRunner";
import { FALLBACK_CAPABILITIES } from "../../hooks/useCapabilities";

function ctx(portfolioCommand?: TerminalRunnerContext["portfolioCommand"]) {
  let lines: string[] = [];
  const c = {
    toolchain: null,
    capabilities: FALLBACK_CAPABILITIES,
    codeBuffers: {},
    activeFile: "",
    macReadiness: null,
    isTauri: false,
    onCargoOutcome: () => {},
    onSetupEvent: () => {},
    runCompileCheck: () => ({ success: true, output: "" }),
    portfolioCommand,
    setTerminalLines: (v: string[] | ((prev: string[]) => string[])) => {
      lines = typeof v === "function" ? v(lines) : v;
    },
  } as unknown as TerminalRunnerContext;
  return { c, lines: () => lines };
}

describe("the terminal's checkpoint commands, outside a QA build", () => {
  it("say they are not available", async () => {
    const t = ctx();
    const r = await executeWalkthroughAndSpecial(
      t.c,
      "portfolio adopt act1",
      ["portfolio", "adopt", "act1"],
      "portfolio",
      "~$",
      "",
    );
    expect(r.handled).toBe(true);
    expect(r.result.success).toBe(false);
    expect(t.lines()).toContain(PORTFOLIO_UNAVAILABLE);
  });

  it("are not in help", () => {
    const t = ctx();
    executeFallbackCommand(t.c, "help", "help", ["help"], "~$", "", []);
    expect(t.lines().join("\n")).not.toContain("portfolio");
  });

  it("are there in a QA build", async () => {
    const t = ctx(async (args) => [`checkpoints: ${args.join(" ")}`]);
    await executeWalkthroughAndSpecial(
      t.c,
      "portfolio checkpoints",
      ["portfolio", "checkpoints"],
      "portfolio",
      "~$",
      "",
    );
    expect(t.lines()).toContain("checkpoints: checkpoints");
    const help = ctx(async () => []);
    executeFallbackCommand(help.c, "help", "help", ["help"], "~$", "", []);
    expect(help.lines().join("\n")).toContain("portfolio adopt ID");
  });
});
