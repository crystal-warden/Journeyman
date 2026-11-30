import { describe, it, expect } from "vitest";
import { chapterLabel, buildChapterNav, lessonMarking, navOptionText, packLabels } from "./chapterNav";

describe("chapterLabel", () => {
  it("numbers a section by its chapter and section", () => {
    expect(chapterLabel("ch03-02-data-types", "Data Types").text).toBe("3.2 Data Types");
    expect(chapterLabel("ch17-05-x", "X").text).toBe("17.5 X");
  });
  it("numbers a chapter's opening page by the chapter alone", () => {
    expect(chapterLabel("ch03-00-common-programming-concepts", "Common Programming Concepts").text).toBe(
      "3 Common Programming Concepts",
    );
  });
  it("letters the appendices and drops the title's own prefix", () => {
    expect(chapterLabel("appendix-01-keywords", "Appendix A: Keywords").text).toBe("Appendix A Keywords");
    expect(chapterLabel("appendix-02-operators", "Appendix B: Operators and Symbols").text).toBe(
      "Appendix B Operators and Symbols",
    );
    expect(chapterLabel("appendix-07-nightly-rust", "Appendix G - How Rust is Made").text).toBe(
      "Appendix G How Rust is Made",
    );
    expect(chapterLabel("appendix-00", "Appendix").text).toBe("Appendix");
  });
  it("shows front matter by title alone", () => {
    const front = [
      ["title-page", "The Rust Programming Language"],
      ["foreword", "Foreword"],
      ["ch00-00-introduction", "Introduction"],
    ];
    for (const [id, t] of front) {
      const l = chapterLabel(id, t);
      expect(l.kind).toBe("front");
      expect(l.text).toBe(t);
      expect(l.number).toBeNull();
    }
  });
  it("invents no numbers for ids of another shape", () => {
    const others = [
      ["py01-hello-python", "Hello, Python"],
      ["ch01-the-shared-model", "The Shared Model"],
      ["wire-facet", "Facet"],
      ["ch-the-whole-chain", "The Whole Chain"],
    ];
    for (const [id, t] of others) {
      const l = chapterLabel(id, t);
      expect(l.text).toBe(t);
      expect(l.number).toBeNull();
    }
  });
});

describe("buildChapterNav", () => {
  const book = [
    { id: "title-page", title: "The Book" },
    { id: "ch00-00-introduction", title: "Introduction" },
    { id: "ch03-00-common", title: "Common Concepts" },
    { id: "ch03-01-vars", title: "Variables" },
    { id: "ch03-02-data-types", title: "Data Types" },
    { id: "ch04-01-own", title: "Ownership" },
    { id: "appendix-00", title: "Appendix" },
    { id: "appendix-01-keywords", title: "Appendix A: Keywords" },
  ];
  it("groups sections under their chapter, front matter first and appendices last", () => {
    const g = buildChapterNav(book);
    expect(g.map((x) => x.heading)).toEqual(["Front matter", "Chapter 3: Common Concepts", "Chapter 4", "Appendices"]);
    expect(g[1].items.map((i) => i.label.text)).toEqual(["3 Common Concepts", "3.1 Variables", "3.2 Data Types"]);
  });
  it("keeps each page's index in the pack's list", () => {
    const g = buildChapterNav(book);
    expect(g[1].items.map((i) => i.index)).toEqual([2, 3, 4]);
  });
  it("returns a single heading-less group for a pack with no numbering", () => {
    const g = buildChapterNav([
      { id: "py01-a", title: "A" },
      { id: "py02-b", title: "B" },
    ]);
    expect(g).toHaveLength(1);
    expect(g[0].heading).toBeNull();
    expect(g[0].items.map((i) => i.label.text)).toEqual(["A", "B"]);
  });
});

describe("navOptionText", () => {
  const label = chapterLabel("ch03-02-data-types", "Data Types");
  it("adds the lesson and completion marks as words", () => {
    expect(navOptionText(label, { teachable: false, completed: false })).toBe("3.2 Data Types");
    expect(navOptionText(label, { teachable: true, completed: false })).toBe("3.2 Data Types (guided lesson)");
    expect(navOptionText(label, { teachable: true, completed: true })).toBe("✓ 3.2 Data Types (guided lesson)");
  });
});

describe("a pack numbered by its parts", () => {
  const chapters = [
    { id: "tut-01", title: "Whetting Your Appetite" },
    { id: "tut-02-01", title: "Invoking the Interpreter" },
    { id: "tut-06-01", title: "More on Modules" },
    { id: "lib-csv", title: "csv" },
    { id: "tut-13", title: "What Now?" },
  ];
  const parts = [
    { title: "Act I, The Desk", first: "tut-01", summary: "" },
    { title: "Act II, The Records", first: "tut-06-01", summary: "" },
    { title: "Further reading", first: "tut-13", summary: "" },
  ];

  it("numbers each page within its part, as a book numbers sections", () => {
    const labels = packLabels(chapters, parts);
    expect(chapters.map((c) => labels.get(c.id)?.text)).toEqual([
      "1.1 Whetting Your Appetite",
      "1.2 Invoking the Interpreter",
      "2.1 More on Modules",
      "2.2 csv",
      "3.1 What Now?",
    ]);
    expect(buildChapterNav(chapters, parts)[1].items.map((i) => i.label.text)).toEqual([
      "2.1 More on Modules",
      "2.2 csv",
    ]);
  });

  it("never renumbers a pack whose ids carry their own numbers", () => {
    const rust = [{ id: "ch03-02-data-types", title: "Data Types" }];
    const labels = packLabels(rust, [{ title: "Part 1", first: "ch03-02-data-types", summary: "" }]);
    expect(labels.get("ch03-02-data-types")?.text).toBe("3.2 Data Types");
  });

  it("marks lessons only where they are the minority, and readings otherwise", () => {
    expect(lessonMarking(20, 111)).toBe("lessons");
    expect(lessonMarking(125, 128)).toBe("readings");
    const label = chapterLabel("x", "What Now?");
    expect(navOptionText(label, { teachable: true, completed: false }, "readings")).toBe("What Now?");
    expect(navOptionText(label, { teachable: false, completed: false }, "readings")).toBe("What Now? (reading)");
  });
});
