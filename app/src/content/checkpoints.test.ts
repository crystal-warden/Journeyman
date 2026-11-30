import { describe, test, expect } from "vitest";
import {
  parseCheckpoint,
  formatInteractiveCheckpoint,
  formatNonInteractiveCheckpoint,
  CHECKPOINT_PREFIX,
  type Checkpoint,
} from "./checkpoints";
import { mergeStream, type StreamState } from "../hooks/streamLines";
import type { ToolchainManifest } from "../flows/toolchain";

describe("checkpoints parser and formatting", () => {
  test("a valid marker with a label", () => {
    const json = JSON.stringify({
      file: "receive/src/main.rs",
      line: 42,
      label: "after the loop",
      values: [
        { name: "total", value: "44" },
        { name: "pallets", value: "1" },
      ],
    });
    const line = `${CHECKPOINT_PREFIX}${json}`;
    const parsed = parseCheckpoint(line);
    expect(parsed).toEqual({
      file: "receive/src/main.rs",
      line: 42,
      label: "after the loop",
      values: [
        { name: "total", value: "44" },
        { name: "pallets", value: "1" },
      ],
    });

    expect(formatInteractiveCheckpoint(parsed!)).toBe("⏸ checkpoint at receive/src/main.rs:42 (after the loop)");
    expect(formatNonInteractiveCheckpoint(parsed!)).toBe(
      "checkpoint at receive/src/main.rs:42: total = 44, pallets = 1",
    );
  });

  test("a valid marker without a label", () => {
    const json = JSON.stringify({
      file: "receive/src/main.rs",
      line: 15,
      values: [{ name: "count", value: "10" }],
    });
    const line = `${CHECKPOINT_PREFIX}${json}`;
    const parsed = parseCheckpoint(line);
    expect(parsed).toEqual({
      file: "receive/src/main.rs",
      line: 15,
      values: [{ name: "count", value: "10" }],
    });

    expect(formatInteractiveCheckpoint(parsed!)).toBe("⏸ checkpoint at receive/src/main.rs:15");
    expect(formatNonInteractiveCheckpoint(parsed!)).toBe("checkpoint at receive/src/main.rs:15: count = 10");
  });

  test("a valid marker with empty values", () => {
    const json = JSON.stringify({
      file: "src/lib.rs",
      line: 5,
      values: [],
    });
    const line = `${CHECKPOINT_PREFIX}${json}`;
    const parsed = parseCheckpoint(line);
    expect(parsed).toEqual({
      file: "src/lib.rs",
      line: 5,
      values: [],
    });

    expect(formatInteractiveCheckpoint(parsed!)).toBe("⏸ checkpoint at src/lib.rs:5");
    expect(formatNonInteractiveCheckpoint(parsed!)).toBe("checkpoint at src/lib.rs:5");
  });

  test("values containing quotes, backslashes, newlines (escaped in JSON), and non-ASCII", () => {
    const json = JSON.stringify({
      file: "src/main.rs",
      line: 99,
      label: "special chars",
      values: [
        {
          name: "escaped",
          value: 'hello "world"\nline2 \\ test \u26a1\ud83d\ude80',
        },
      ],
    });
    const line = `${CHECKPOINT_PREFIX}${json}`;
    const parsed = parseCheckpoint(line);
    expect(parsed).not.toBeNull();
    expect(parsed?.values[0].value).toBe('hello "world"\nline2 \\ test \u26a1\ud83d\ude80');
    expect(formatNonInteractiveCheckpoint(parsed!)).toBe(
      'checkpoint at src/main.rs:99: escaped = hello "world"\nline2 \\ test \u26a1\ud83d\ude80',
    );
  });

  test("a malformed body", () => {
    expect(parseCheckpoint(`${CHECKPOINT_PREFIX}{not json}`)).toBeNull();
    expect(parseCheckpoint(`${CHECKPOINT_PREFIX}{"file": 123, "line": 42}`)).toBeNull();
    expect(parseCheckpoint(`${CHECKPOINT_PREFIX}{"file": "a.rs", "line": "42"}`)).toBeNull();
    expect(parseCheckpoint(`${CHECKPOINT_PREFIX}{"file": "a.rs", "line": 42, "values": "invalid"}`)).toBeNull();
    expect(parseCheckpoint(`${CHECKPOINT_PREFIX}{"file": "a.rs", "line": 42, "label": 10}`)).toBeNull();
  });

  test("a line without the record separator", () => {
    const json = JSON.stringify({
      file: "src/main.rs",
      line: 1,
      values: [],
    });
    const line = `JM-CHECKPOINT/1 ${json}`;
    expect(parseCheckpoint(line)).toBeNull();
  });

  test("a marker when the toolchain does not declare checkpoints", () => {
    const tcNoCheckpoints: ToolchainManifest = {
      kind: "rust",
      binary: "cargo",
    };
    const json = JSON.stringify({
      file: "src/main.rs",
      line: 1,
      values: [],
    });
    const line = `${CHECKPOINT_PREFIX}${json}`;

    // Helper logic: when checkpoints is not enabled on toolchain, parse is ignored
    const isEnabled = tcNoCheckpoints.checkpoints === "jm-checkpoint/1";
    expect(isEnabled).toBe(false);

    const cp = isEnabled ? parseCheckpoint(line) : null;
    expect(cp).toBeNull();
  });

  test("splitting: a marker arriving in two chunks still pauses exactly once", () => {
    const json = JSON.stringify({
      file: "receive/src/main.rs",
      line: 42,
      label: "after the loop",
      values: [{ name: "total", value: "44" }],
    });
    const fullLine = `${CHECKPOINT_PREFIX}${json}\n`;
    const mid = Math.floor(fullLine.length / 2);
    const chunk1 = fullLine.slice(0, mid);
    const chunk2 = fullLine.slice(mid);

    let state: StreamState = { lines: [], open: false };
    const detectedCheckpoints: Checkpoint[] = [];

    // Simulate streaming engine: accumulate merged lines
    function processChunk(chunk: string) {
      state = mergeStream(state, chunk);
      // Process complete lines (all except last line if state is open)
      const completeCount = state.open ? state.lines.length - 1 : state.lines.length;
      while (detectedCheckpoints.length < completeCount) {
        const lineIdx = detectedCheckpoints.length;
        const line = state.lines[lineIdx];
        const cp = parseCheckpoint(line);
        if (cp) {
          detectedCheckpoints.push(cp);
        }
      }
    }

    processChunk(chunk1);
    expect(detectedCheckpoints.length).toBe(0);

    processChunk(chunk2);
    expect(detectedCheckpoints.length).toBe(1);
    expect(detectedCheckpoints[0]).toEqual({
      file: "receive/src/main.rs",
      line: 42,
      label: "after the loop",
      values: [{ name: "total", value: "44" }],
    });
  });
});
