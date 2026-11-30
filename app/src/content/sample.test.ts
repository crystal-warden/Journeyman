import { describe, expect, it } from "vitest";
import { lockedChapterIds, partsByChapter } from "./sample";
import { buildChapterNav, navOptionText, chapterLabel } from "../features/reader/chapterNav";

const chapters = ["tut-01", "tut-02-01", "cap-P1", "tut-06-01", "tut-07-01"].map((id) => ({ id, title: id }));
const parts = [
  { title: "Act I, The Desk", summary: "Numbers to functions.", first: "tut-01" },
  { title: "Act II, The Records", first: "tut-06-01" },
];

describe("a pack's free sample", () => {
  it("locks every chapter after the sample until the pack is activated", () => {
    const locked = lockedChapterIds(chapters, { through: "cap-P1" }, false, true);
    expect([...locked]).toEqual(["tut-06-01", "tut-07-01"]);
    expect(lockedChapterIds(chapters, { through: "cap-P1" }, true, true).size).toBe(0);
  });

  it("leaves a pack without a sample, or with a sample naming no chapter, wholly open", () => {
    expect(lockedChapterIds(chapters, undefined, false, true).size).toBe(0);
    expect(lockedChapterIds(chapters, { through: "no-such-page" }, false, true).size).toBe(0);
  });

  it("locks nothing in a build without paid packs, so a pack's full content is open", () => {
    expect(lockedChapterIds(chapters, { through: "cap-P1" }, false, false).size).toBe(0);
  });
});

describe("the content map", () => {
  it("assigns each chapter the part it falls in, from its first chapter to the next part's", () => {
    const partOf = partsByChapter(chapters, parts);
    expect(partOf.get("cap-P1")?.title).toBe("Act I, The Desk");
    expect(partOf.get("tut-07-01")?.title).toBe("Act II, The Records");
  });

  it("groups the chapter list by the declared parts, in order", () => {
    const nav = buildChapterNav(chapters, parts);
    expect(nav.map((g) => [g.heading, g.items.map((i) => i.id)])).toEqual([
      ["Act I, The Desk", ["tut-01", "tut-02-01", "cap-P1"]],
      ["Act II, The Records", ["tut-06-01", "tut-07-01"]],
    ]);
  });

  it("names a locked page as part of the full pack in the jump list", () => {
    const text = navOptionText(chapterLabel("tut-06-01", "More on Modules"), {
      teachable: true,
      completed: false,
      locked: true,
    });
    expect(text).toBe("🔒 More on Modules (guided lesson) (full pack)");
  });
});
