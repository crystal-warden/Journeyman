import { describe, it, expect } from "vitest";
import { completedChapterIds, computePackProgress } from "../utils/libraryProgress";
import type { InstalledPack } from "../content/packLoader";

describe("Library card data progress scoping", () => {
  const packRust: InstalledPack = {
    id: "rust-book",
    name: "Rust Book",
    version: "1.0.0",
    description: "Learn Rust",
    lessons: 10,
    chapters: 12,
    toolchain: "rust",
  };

  const packPython: InstalledPack = {
    id: "python-book",
    name: "Python Book",
    version: "0.1.0",
    description: "Learn Python",
    lessons: 5,
    chapters: 5,
    toolchain: "python",
  };

  it("counts progress from pack-scoped keys only, never another pack's keys", () => {
    const mockFlowProgress = {
      "rust-book:ch01": { current: "done", visited: ["start", "done"] },
      "rust-book:ch02": { current: "done", visited: ["start", "done"] },
      "python-book:ch01": { current: "done", visited: ["start", "done"] },
      "python-book:ch02": { current: "done", visited: ["start", "done"] },
      "python-book:ch03": { current: "done", visited: ["start", "done"] },
    };

    const mockQuizSets = ["rust-book:ch01", "python-book:ch01", "python-book:ch02", "python-book:ch04"];

    const rustProgress = computePackProgress(packRust.id, packRust.lessons, mockFlowProgress, mockQuizSets);

    const pythonProgress = computePackProgress(packPython.id, packPython.lessons, mockFlowProgress, mockQuizSets);

    // Rust book has ch01 & ch02 completed = 2
    expect(rustProgress.completed).toBe(2);
    expect(rustProgress.total).toBe(10);
    expect(rustProgress.hasProgress).toBe(true);

    // Python book has ch01, ch02, ch03, ch04 completed = 4
    expect(pythonProgress.completed).toBe(4);
    expect(pythonProgress.total).toBe(5);
    expect(pythonProgress.hasProgress).toBe(true);
  });

  it("counts a lesson resting on its `complete` step as complete, and one still on its way as not", () => {
    const flow = {
      "python:cli-argv": { current: "complete", visited: ["brief", "write", "complete"] },
      "python:cli-file": { current: "write", visited: ["brief", "write"] },
    };
    expect(completedChapterIds("python", flow, [])).toEqual(new Set(["cli-argv"]));
  });

  it("does not count a lesson complete because its question set was answered while its work was not done", () => {
    const flow = { "python:cap-P4": { current: "trace", visited: ["brief", "write", "trace"] } };
    const quiz = ["python:cap-P4", "python:tut-13"];
    // cap-P4 has a guided lesson; tut-13 is a reading with only questions.
    const teachable = new Set(["cap-P4"]);
    expect(completedChapterIds("python", flow, quiz, teachable)).toEqual(new Set(["tut-13"]));
  });

  it("reports 0 completed and hasProgress=false when no pack-scoped keys exist", () => {
    const mockFlowProgress = {
      "other-pack:ch01": { current: "done", visited: ["start", "done"] },
    };
    const mockQuizSets = ["other-pack:ch01"];

    const progress = computePackProgress(packRust.id, packRust.lessons, mockFlowProgress, mockQuizSets);

    expect(progress.completed).toBe(0);
    expect(progress.total).toBe(10);
    expect(progress.hasProgress).toBe(false);
  });

  it("supports pack-qualified versioned quiz set keys (pack@version:chapter)", () => {
    const mockQuizSets = ["rust-book@1.0.0:ch05"];
    const progress = computePackProgress(packRust.id, packRust.lessons, {}, mockQuizSets);
    expect(progress.completed).toBe(1);
    expect(progress.hasProgress).toBe(true);
  });
});

describe("InstalledPack index fields", () => {
  it("allows optional version, description, lessons, chapters, and toolchain fields", () => {
    const pack: InstalledPack = {
      id: "full-pack",
      name: "Full Pack",
      version: "2.0.0",
      description: "Full declared pack",
      lessons: 15,
      chapters: 20,
      toolchain: "rust",
    };

    expect(pack.id).toBe("full-pack");
    expect(pack.name).toBe("Full Pack");
    expect(pack.version).toBe("2.0.0");
    expect(pack.description).toBe("Full declared pack");
    expect(pack.lessons).toBe(15);
    expect(pack.chapters).toBe(20);
    expect(pack.toolchain).toBe("rust");
  });

  it("allows minimal InstalledPack with only id and name for backward compatibility", () => {
    const pack: InstalledPack = {
      id: "minimal",
      name: "Minimal Pack",
    };

    expect(pack.id).toBe("minimal");
    expect(pack.name).toBe("Minimal Pack");
    expect(pack.version).toBeUndefined();
    expect(pack.description).toBeUndefined();
    expect(pack.lessons).toBeUndefined();
    expect(pack.chapters).toBeUndefined();
    expect(pack.toolchain).toBeUndefined();
  });
});
