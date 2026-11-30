import { describe, expect, it } from "vitest";
import appSrcRaw from "../../App.tsx?raw";

// Read with its whitespace folded, so a formatter's line breaks do not change what the test sees.
const appSrc = appSrcRaw.replace(/\s+/g, " ");

// The frontend refactor once passed the reader panel a hard-wired tab (`readerTab="reader"` and a no-op
// setter), so the Guided Path and the other tabs could not be opened at all, and the command palette's
// panel commands did nothing. This pins the real state in place.
describe("the reader panel's tab", () => {
  it("is real state that the panel, the palette and chapter jumps can change", () => {
    expect(appSrc).toMatch(/useState<ReaderTab>\("reader"\)/);
    expect(appSrc).toMatch(/readerTab=\{readerTab\} setReaderTab=\{setReaderTab\}/);
    // The palette's entry opens the tab through the same route as the View shortcut, which also moves focus to it.
    expect(appSrc).toMatch(/run: \(\) => openReaderTab\("browser", showReaderTab\)/);
    expect(appSrc).toMatch(
      /const showReaderTab = \(tab: ReaderTab\) => \{ prefs\.setReaderCovered\(false\); setReaderTab\(tab\); \}/,
    );
    expect(appSrc).not.toMatch(/setReaderTab=\{\(\) => \{\}\}/);
  });
});
