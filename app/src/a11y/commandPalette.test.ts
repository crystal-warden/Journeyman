import { describe, it, expect } from "vitest";
import { moveSelection, scoreCommand, searchCommands, type Command } from "./commandPalette";

/**
 * Ranking is the behaviour worth testing here: what a learner types is rarely what a chapter is
 * called, and a palette that cannot find "Ownership" from "own" sends them back to the mouse — which
 * for the users this feature exists for means back to nothing.
 */

const cmd = (id: string, title: string, extra: Partial<Command> = {}): Command => ({
  id,
  title,
  kind: "chapter",
  run: () => {},
  ...extra,
});

const BOOK = [
  cmd("ch04-01", "Ch04 01 What Is Ownership", { hint: "Chapter 15" }),
  cmd("ch04-02", "Ch04 02 References And Borrowing", { hint: "Chapter 16" }),
  cmd("ch21-02", "Ch21 02 Multithreaded", { hint: "Chapter 104" }),
  cmd("panel-reader", "Open the eReader", {
    kind: "panel",
    keywords: ["book", "chapter"],
  }),
  cmd("panel-record", "Open the Practice Record", {
    kind: "panel",
    keywords: ["ledger", "export"],
  }),
];

describe("finds what the learner half-remembers", () => {
  it("matches a prefix", () => {
    expect(searchCommands("ch04", BOOK)[0].command.id).toBe("ch04-01");
  });

  it("matches a word from the middle of a title", () => {
    // Nobody types a chapter's full name; they type the concept.
    expect(searchCommands("borrow", BOOK)[0].command.id).toBe("ch04-02");
    expect(searchCommands("ownership", BOOK)[0].command.id).toBe("ch04-01");
  });

  it("matches a subsequence of initials", () => {
    // "rab" -> "...References And Borrowing" — forgiving of a half-remembered name, which is the
    // whole difference between a fuzzy palette and a filter box.
    expect(searchCommands("rab", BOOK)[0].command.id).toBe("ch04-02");
  });

  it("ranks a title match above a keyword match", () => {
    // The title is what the learner can see, so it must win. "chapter" is a keyword of the eReader
    // panel but appears in no title here.
    const top = searchCommands("chapter", BOOK)[0];
    expect(top.command.id).toBe("panel-reader");
  });

  it("finds a panel by a word that is not in its name", () => {
    // Someone looking for their study record may well type "export" or "ledger".
    expect(searchCommands("ledger", BOOK)[0].command.id).toBe("panel-record");
    expect(searchCommands("export", BOOK)[0].command.id).toBe("panel-record");
  });

  it("returns nothing rather than noise when there is no match", () => {
    expect(searchCommands("zzzqqq", BOOK)).toEqual([]);
    expect(scoreCommand("zzzqqq", BOOK[0])).toBeNull();
  });

  it("is case-insensitive in both directions", () => {
    expect(searchCommands("OWNERSHIP", BOOK)[0].command.id).toBe("ch04-01");
    expect(searchCommands("ownership", BOOK)[0].command.id).toBe("ch04-01");
  });

  it("prefers the shorter title when two match equally", () => {
    // With everything else equal the more specific entry is the one that was meant.
    const ranked = searchCommands("open the", [
      cmd("long", "Open the Practice Record and Export It", { kind: "panel" }),
      cmd("short", "Open the eReader", { kind: "panel" }),
    ]);
    expect(ranked[0].command.id).toBe("short");
  });
});

describe("what the palette shows before you type", () => {
  it("opens with something useful rather than an empty list", () => {
    // An empty palette makes the user guess what it can do.
    const initial = searchCommands("", BOOK);
    expect(initial.length).toBe(BOOK.length);
  });

  it("puts panels and actions before chapters", () => {
    // Few, and always relevant; 111 chapters would bury them.
    const kinds = searchCommands("", BOOK).map((m) => m.command.kind);
    expect(kinds.slice(0, 2)).toEqual(["panel", "panel"]);
    expect(kinds[kinds.length - 1]).toBe("chapter");
  });

  it("caps the list so a 111-chapter book cannot flood it", () => {
    const many = Array.from({ length: 200 }, (_, i) => cmd(`c${i}`, `Chapter ${i}`));
    expect(searchCommands("", many, 40)).toHaveLength(40);
    expect(searchCommands("chapter", many, 40)).toHaveLength(40);
  });
});

describe("highlight positions point at the characters that matched", () => {
  it("reports prefix hits", () => {
    expect(scoreCommand("ch04", BOOK[0])!.hits).toEqual([0, 1, 2, 3]);
  });

  it("reports substring hits at their real offset", () => {
    const m = scoreCommand("borrow", BOOK[1])!;
    const title = BOOK[1].title.toLowerCase();
    expect(m.hits.map((i) => title[i]).join("")).toBe("borrow");
  });

  it("reports scattered hits for a subsequence", () => {
    const m = scoreCommand("rab", BOOK[1])!;
    expect(m.hits).toHaveLength(3);
    // Strictly increasing — a subsequence, never re-using a position.
    expect(m.hits.every((v, i) => i === 0 || v > m.hits[i - 1])).toBe(true);
  });
});

describe("keyboard selection wraps, because a stuck highlight reads as broken", () => {
  it("wraps forward off the end", () => {
    expect(moveSelection(2, 1, 3)).toBe(0);
  });

  it("wraps backward off the start", () => {
    // Someone who opens the palette and presses Up expects the last item, not nothing.
    expect(moveSelection(0, -1, 3)).toBe(2);
  });

  it("stays put with an empty list instead of returning -1", () => {
    // -1 would index nothing and make `aria-activedescendant` point at a missing id.
    expect(moveSelection(0, 1, 0)).toBe(0);
    expect(moveSelection(0, -1, 0)).toBe(0);
  });
});
