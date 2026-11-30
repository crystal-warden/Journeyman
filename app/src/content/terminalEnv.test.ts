import { describe, it, expect } from "vitest";
import { parseAndValidateLearnerEnv } from "./terminalEnv";

describe("parseAndValidateLearnerEnv", () => {
  const learnerEnvSpec = {
    RUST_BACKTRACE: ["0", "1", "full"],
  };

  it("parses valid allowed environment variables", () => {
    const res = parseAndValidateLearnerEnv("RUST_BACKTRACE=1 cargo run", learnerEnvSpec);
    expect(res).toEqual({
      valid: true,
      env: { RUST_BACKTRACE: "1" },
      command: "cargo run",
    });
  });

  it("preserves quoted argument inner spacing", () => {
    const res = parseAndValidateLearnerEnv('RUST_BACKTRACE=1 cargo run -- "a  b"', learnerEnvSpec);
    expect(res).toEqual({
      valid: true,
      env: { RUST_BACKTRACE: "1" },
      command: 'cargo run -- "a  b"',
    });
  });

  it("refuses unallowed environment variables", () => {
    const res = parseAndValidateLearnerEnv("FOO=bar cargo run", learnerEnvSpec);
    expect(res.valid).toBe(false);
    expect(res.error).toBe("FOO environment variable is not allowed here");
  });

  it("refuses unallowed values for allowed environment variables", () => {
    const res = parseAndValidateLearnerEnv("RUST_BACKTRACE=2 cargo run", learnerEnvSpec);
    expect(res.valid).toBe(false);
    expect(res.error).toBe("RUST_BACKTRACE can be 0, 1, or full here");
  });

  it("refuses a value with shell metacharacters", () => {
    const res = parseAndValidateLearnerEnv("RUST_BACKTRACE=1;rm cargo run", learnerEnvSpec);
    expect(res.valid).toBe(false);
    expect(res.error).toBe("RUST_BACKTRACE can be 0, 1, or full here");
  });

  it("handles commands without environment variables", () => {
    const res = parseAndValidateLearnerEnv('cargo run -- "hello  world"', learnerEnvSpec);
    expect(res).toEqual({
      valid: true,
      env: {},
      command: 'cargo run -- "hello  world"',
    });
  });
});
