import { describe, expect, it } from "vitest";
import { plainTerminalText } from "./plainText";

describe("plainTerminalText", () => {
  it("turns the em dash a keyboard made from -- back into --", () => {
    expect(plainTerminalText("cargo —version")).toBe("cargo --version");
    expect(plainTerminalText("cargo test — —nocapture")).toBe("cargo test -- --nocapture");
  });
  it("straightens quotes, en dashes, and ellipses", () => {
    expect(plainTerminalText("“hi” ‘x’ a–b wait…")).toBe("\"hi\" 'x' a-b wait...");
  });
  it("leaves plain text alone", () => {
    expect(plainTerminalText("RUST_BACKTRACE=1 cargo run -p receive")).toBe("RUST_BACKTRACE=1 cargo run -p receive");
  });
});
