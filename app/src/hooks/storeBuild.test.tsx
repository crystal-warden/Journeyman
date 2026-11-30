import { describe, it, expect } from "vitest";
import { createRef } from "react";
import { renderToString } from "react-dom/server";
import { FALLBACK_CAPABILITIES, isStoreBuild, parseCapabilities } from "./useCapabilities";
import { STORE_BUILD_NO_DEBUGGER } from "../features/app/useAppDebugger";
import { TerminalPanel } from "../features/terminal/TerminalPanel";

describe("store build flag", () => {
  it("is off unless the backend says so", () => {
    expect(isStoreBuild(FALLBACK_CAPABILITIES)).toBe(false);
    expect(isStoreBuild(parseCapabilities({ enabled: [], locked: [] }))).toBe(false);
    expect(isStoreBuild(parseCapabilities({ enabled: [], locked: [], store_build: false }))).toBe(false);
  });

  it("survives parsing when the backend reports the store build", () => {
    expect(isStoreBuild(parseCapabilities({ enabled: [], locked: [], store_build: true }))).toBe(true);
  });

  it("explains the missing debugger instead of failing", () => {
    expect(STORE_BUILD_NO_DEBUGGER).toMatch(/App Store/);
    expect(STORE_BUILD_NO_DEBUGGER).toMatch(/dbg!/);
  });
});

describe("Command Line Tools banner", () => {
  const render = (onInstallMacClt?: () => void) =>
    renderToString(
      <TerminalPanel
        terminalLines={[]}
        terminalInput=""
        setTerminalInput={() => {}}
        executeTerminalCommand={() => {}}
        clearTerminal={() => {}}
        terminalEndRef={createRef<HTMLDivElement>()}
        macReadiness={{
          ready: false,
          missing_reason: "run xcode-select --install",
        }}
        onInstallMacClt={onInstallMacClt}
      />,
    );

  it("offers the installer button in the direct build", () => {
    const html = render(() => {});
    expect(html).toContain("run xcode-select --install");
    expect(html).toContain("Install the Command Line Tools");
  });

  it("shows only the instruction in the store build", () => {
    const html = render(undefined);
    expect(html).toContain("run xcode-select --install");
    expect(html).not.toContain("Install the Command Line Tools");
  });
});
