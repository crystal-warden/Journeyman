import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { capabilitiesReport } from "../terminal/terminalRunner";
import { ownToolchainNote } from "../terminal/useTerminal";
import { WelcomeBanner } from "./WelcomeBanner";

const python = { kind: "python", binary: "python", commands: [] } as never;

describe("what the shell says, for a Python learner", () => {
  it("`capabilities` reports the measured computer and the real tier, never a fixed one", () => {
    const lines = capabilitiesReport({
      enabled: ["terminal"],
      locked: ["chat_mentor_basic"],
      tier: "floor",
      device: { ram_gb: 8.3, ram_source: "host", vram_gb: 0, cpu_cores: 4, unified: false },
      capabilities: [{ id: "cap.chat_mentor_basic", enabled: false, reason: "needs 3B @ interactive, budget 0B" }],
    }).join("\n");
    expect(lines).toContain("8.3 GB memory, 4 cores");
    expect(lines).toContain("Device tier: floor (no local model runs here)");
    expect(lines).toContain("chat_mentor_basic: needs 3B @ interactive, budget 0B");
    expect(lines).not.toMatch(/8GB RAM, 0 VRAM|PrismPath Resolution Core/);
  });

  it("says when the toolchain is the learner's own, and that it is not guaranteed", () => {
    const note = ownToolchainNote("/usr/bin/python3", "cpython-3.14.8");
    expect(note).toContain("your own /usr/bin/python3");
    expect(note).toContain("cpython-3.14.8");
    expect(note).toMatch(/not guaranteed/);
  });

  it("the welcome banner points at the lesson and the Stuck? panel when the pack has lessons, and names the mentor only where one runs", () => {
    const floor = renderToString(<WelcomeBanner show toolchain={python} onDismiss={() => {}} />);
    expect(floor).toContain("says what to do next");
    expect(floor).not.toMatch(/mentor/i);
    expect(floor).toMatch(/<strong>Stuck\?<\/strong> panel under the lesson/);
    const mid = renderToString(<WelcomeBanner show toolchain={python} mentorAvailable onDismiss={() => {}} />);
    expect(mid).toMatch(/<strong>Stuck\?<\/strong> panel/);
    expect(mid).toMatch(/also <strong>ask<\/strong> the mentor/);
    const bookMentor = renderToString(
      <WelcomeBanner show toolchain={python} hasLessons={false} mentorAvailable onDismiss={() => {}} />,
    );
    expect(bookMentor).toMatch(/Ask<\/strong> the mentor/);
    expect(bookMentor).not.toMatch(/Stuck/);
    const bookOnly = renderToString(<WelcomeBanner show toolchain={python} hasLessons={false} onDismiss={() => {}} />);
    expect(bookOnly).not.toMatch(/lesson/i);
    expect(bookOnly).toMatch(/Read<\/strong> the book/);
  });
});
