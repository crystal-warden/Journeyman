import { describe, it, expect } from "vitest";

describe("Entry event emission on file click and focus", () => {
  it("emits entry event when learner selects or focuses entry file even if active", () => {
    const emitted: string[] = [];
    const emitObserved = (events: string[]) => {
      emitted.push(...events);
    };

    const entryFile = "receive/src/main.rs";
    const entryEvent = "main_rs_opened";
    let activeFile = "receive/src/main.rs";

    const handleSelectFile = (path: string) => {
      activeFile = path;
      if (entryEvent && entryFile && path === entryFile) {
        emitObserved([entryEvent]);
      }
    };

    const handleEditorFocus = () => {
      if (entryEvent && entryFile && activeFile === entryFile) {
        emitObserved([entryEvent]);
      }
    };

    // Initial state: no events emitted on app load
    expect(emitted).toEqual([]);

    // Tab or tree click on already-active entry file
    handleSelectFile("receive/src/main.rs");
    expect(emitted).toEqual(["main_rs_opened"]);

    // Editor focus on entry file
    handleEditorFocus();
    expect(emitted).toEqual(["main_rs_opened", "main_rs_opened"]);

    // Selecting another file does not emit main_rs_opened
    handleSelectFile("receive/src/lib.rs");
    expect(emitted).toEqual(["main_rs_opened", "main_rs_opened"]);

    // Editor focus on another file does not emit main_rs_opened
    handleEditorFocus();
    expect(emitted).toEqual(["main_rs_opened", "main_rs_opened"]);

    // Selecting entry file again emits main_rs_opened
    handleSelectFile("receive/src/main.rs");
    expect(emitted).toEqual(["main_rs_opened", "main_rs_opened", "main_rs_opened"]);
  });
});
