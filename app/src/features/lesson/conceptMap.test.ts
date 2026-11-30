import { describe, expect, it } from "vitest";
import { conceptMap, conceptSummary, countConcepts, filterConceptMap, parseConceptLedger } from "./conceptMap";
import type { Chapter } from "../../types";
import type { PackPart } from "../../content/sample";

const ch = (id: string, title: string): Chapter => ({ id, title, content: "" });

// A pack with parts (the Python pack's shape): ids carry no numbers, the acts give the headings.
const pyChapters = [
  ch("jm-start", "Start here"),
  ch("run-script", "Run a script"),
  ch("numbers", "Numbers"),
  ch("strings", "Strings"),
  ch("lists", "Lists"),
  ch("while", "While loops"),
  ch("files", "Files"),
  ch("csv-report", "A CSV report"),
];
const parts: PackPart[] = [
  { title: "Act I: First steps", first: "jm-start" },
  { title: "Act II: Collections", first: "lists" },
  { title: "Act III: Files", first: "files" },
];

// The ledger as the pack build writes it today, plus the optional fields the 2026-10-31 design adds.
const pyLedger = parseConceptLedger({
  _note: "…",
  concepts: [
    {
      id: "print",
      name: "print()",
      section: "run-script",
      pattern: "x",
      previewed: ["jm-start"],
      kind: "language",
      used_in: ["numbers", "lists", "while", "files", "csv-report", "run-script"],
    },
    { id: "round", name: "round()", section: "numbers", pattern: "x", kind: "language", requires: ["print"] },
    {
      id: "str-convert",
      name: "str() to turn a number into text",
      section: "strings",
      pattern: "x",
      requires: ["round", "nowhere"],
      used_in: ["lists", "lists"],
    },
    { id: "len", name: "len()", section: "lists", pattern: "x", kind: "library" },
    { id: "while", name: "while loops", section: "while", pattern: "x", kind: "weird" },
    { id: "read-error", name: "reading an error message", section: "run-script", kind: "skill", requires: "print" },
    {
      id: "csv",
      name: "the csv module",
      section: "csv-report",
      kind: "library",
      requires: ["len", "str-convert"],
      used_in: ["nowhere"],
    },
    { id: "elsewhere", name: "not in this pack", section: "ch99-01-nowhere", pattern: "x" },
  ],
})!;

describe("the concept ledger file", () => {
  it("reads the shipped shape and refuses what is not one", () => {
    expect(pyLedger.map((c) => c.id)).toEqual([
      "print",
      "round",
      "str-convert",
      "len",
      "while",
      "read-error",
      "csv",
      "elsewhere",
    ]);
    expect(parseConceptLedger(null)).toBeNull();
    expect(parseConceptLedger({ concepts: "no" })).toBeNull();
    expect(parseConceptLedger({ concepts: [{ id: "x" }] })).toBeNull();
    // A malformed entry is dropped; the well-formed ones beside it are kept.
    expect(
      parseConceptLedger({
        concepts: [
          { id: "x", name: "X" },
          { id: "y", name: "Y", section: "s" },
        ],
      }),
    ).toEqual([{ id: "y", name: "Y", section: "s" }]);
  });

  it("keeps the new fields when they have the declared shape and treats any other shape as absent", () => {
    const by = new Map(pyLedger.map((c) => [c.id, c]));
    expect(by.get("print")).toEqual({
      id: "print",
      name: "print()",
      section: "run-script",
      kind: "language",
      usedIn: ["numbers", "lists", "while", "files", "csv-report", "run-script"],
    });
    expect(by.get("round")).toMatchObject({ kind: "language", requires: ["print"] });
    // No kind, and used_in with a repeat: kept as written; the map dedupes.
    expect(by.get("str-convert")).toEqual({
      id: "str-convert",
      name: "str() to turn a number into text",
      section: "strings",
      requires: ["round", "nowhere"],
      usedIn: ["lists", "lists"],
    });
    // An unknown kind, and requires that is not a list, are absent.
    expect(by.get("while")).toEqual({ id: "while", name: "while loops", section: "while" });
    expect(by.get("read-error")).toEqual({
      id: "read-error",
      name: "reading an error message",
      section: "run-script",
      kind: "skill",
    });
    // Non-string items in a list are skipped; an empty list is absent.
    expect(
      parseConceptLedger({ concepts: [{ id: "a", name: "A", section: "s", requires: [1, "b", null], used_in: [2] }] }),
    ).toEqual([{ id: "a", name: "A", section: "s", requires: ["b"] }]);
  });

  it("reads an older ledger with none of the new fields", () => {
    const old = parseConceptLedger({
      concepts: [{ id: "a", name: "A", section: "s", pattern: "x", previewed: ["t"] }],
    })!;
    expect(old).toEqual([{ id: "a", name: "A", section: "s" }]);
  });
});

describe("the concept map", () => {
  const progress = {
    completed: new Set(["run-script", "numbers"]),
    readSeconds: (id: string) => (id === "strings" ? 90 : 0),
  };
  const groups = conceptMap(pyLedger, pyChapters, parts, progress);

  it("shows every concept of the pack, grouped by act in book order, with its status in words", () => {
    expect(groups.map((g) => g.heading)).toEqual(["Act I: First steps", "Act II: Collections", "Act III: Files"]);
    expect(groups.map((g) => g.concepts.map((c) => [c.id, c.status]))).toEqual([
      [
        ["print", "learned"],
        ["read-error", "learned"],
        ["round", "learned"],
        ["str-convert", "read"],
      ],
      [
        ["len", "not yet"],
        ["while", "not yet"],
      ],
      [["csv", "not yet"]],
    ]);
  });

  it("links each concept to the lesson that teaches it, numbered by its act", () => {
    const print = groups[0].concepts[0];
    expect(print.taughtIn).toEqual({ id: "run-script", index: 1, text: "1.2 Run a script" });
    expect(print.kind).toBe("language");
    expect(groups[0].concepts[1]).toMatchObject({ kind: "skill", buildsOn: [], usedNext: [] });
    expect(groups[1].concepts[1].kind).toBeNull();
  });

  it("resolves builds-on to the concepts shown and drops ids that name nothing here", () => {
    const strConvert = groups[0].concepts[3];
    expect(strConvert.buildsOn).toEqual([{ id: "round", name: "round()" }]);
    const csv = groups[2].concepts[0];
    expect(csv.buildsOn).toEqual([
      { id: "len", name: "len()" },
      { id: "str-convert", name: "str() to turn a number into text" },
    ]);
  });

  it("lists used-next lessons in book order, once each, without the teaching lesson or pages not in the pack", () => {
    const print = groups[0].concepts[0];
    expect(print.usedNext.map((l) => l.text)).toEqual([
      "1.3 Numbers",
      "2.1 Lists",
      "2.2 While loops",
      "3.1 Files",
      "3.2 A CSV report",
    ]);
    expect(groups[0].concepts[3].usedNext.map((l) => l.id)).toEqual(["lists"]);
    expect(groups[2].concepts[0].usedNext).toEqual([]);
  });

  it("leaves out a concept whose lesson is not in this pack", () => {
    expect(groups.flatMap((g) => g.concepts.map((c) => c.id))).not.toContain("elsewhere");
  });

  it("groups a pack without parts by its chapters, as the table of contents reads", () => {
    const rust = [
      ch("ch01-02-hello-world", "Hello, World!"),
      ch("ch03-00-common-programming-concepts", "Common Programming Concepts"),
      ch("ch03-01-variables-and-mutability", "Variables and Mutability"),
    ];
    const ledger = parseConceptLedger({
      concepts: [
        { id: "fn-main", name: "fn main", section: "ch01-02-hello-world" },
        { id: "let-mut", name: "let mut", section: "ch03-01-variables-and-mutability" },
      ],
    })!;
    const g = conceptMap(ledger, rust, undefined, { completed: new Set(), readSeconds: () => 0 });
    expect(g.map((x) => x.heading)).toEqual(["Chapter 1", "Chapter 3: Common Programming Concepts"]);
    expect(g[1].concepts[0].taughtIn.text).toBe("3.1 Variables and Mutability");
    expect(g[1].concepts[0].status).toBe("not yet");
  });

  it("counts, filters and searches", () => {
    expect(countConcepts(groups)).toEqual({ total: 7, learned: 3, read: 1 });
    const known = filterConceptMap(groups, "known", "");
    expect(known.map((g) => g.concepts.map((c) => c.id))).toEqual([["print", "read-error", "round", "str-convert"]]);
    expect(filterConceptMap(groups, "all", "  LEN").map((g) => g.concepts.map((c) => c.id))).toEqual([["len"]]);
    expect(filterConceptMap(groups, "known", "len")).toEqual([]);
  });

  it("writes the summary the dialog announces so it changes with the filter and the search", () => {
    const all = countConcepts(groups);
    expect(conceptSummary(all, 7, "all", "")).toBe("3 of 7 learned, 1 read. Showing all 7.");
    expect(conceptSummary(all, 4, "known", "")).toBe("3 of 7 learned, 1 read. Showing the 4 you know.");
    expect(conceptSummary(all, 1, "all", "len")).toBe('3 of 7 learned, 1 read. Showing 1 concept matching "len".');
    expect(conceptSummary(all, 0, "known", "len")).toBe('3 of 7 learned, 1 read. No concept you know matches "len".');
    expect(conceptSummary({ total: 7, learned: 0, read: 0 }, 0, "known", "")).toBe(
      "0 of 7 learned. Nothing to show yet: finish or read a lesson first.",
    );
  });
});
