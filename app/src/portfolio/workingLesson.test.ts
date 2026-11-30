import { beforeEach, describe, expect, it } from "vitest";
import {
  deliveredLesson,
  displayedLesson,
  furthestPage,
  noteReading,
  readingReach,
  workingLesson,
} from "./workingLesson";

const order = ["intro", "a1", "a2", "read", "b1", "b2"];
const teachable = new Set(["a1", "a2", "b1", "b2"]);

describe("workingLesson", () => {
  it("is the first teachable lesson not complete", () => {
    expect(workingLesson(order, teachable, new Set(), null)).toBe("a1");
    expect(workingLesson(order, teachable, new Set(["a1"]), null)).toBe("a2");
  });

  it("does not follow the page on screen: only completion moves it", () => {
    // Completing a later lesson out of order leaves the earlier one as the place.
    expect(workingLesson(order, teachable, new Set(["b1"]), null)).toBe("a1");
  });

  it("starts from an adopted checkpoint's anchor", () => {
    expect(workingLesson(order, teachable, new Set(), "b1")).toBe("b1");
    expect(workingLesson(order, teachable, new Set(["b1"]), "b1")).toBe("b2");
  });

  it("falls back to the start when the anchor is not in the course", () => {
    expect(workingLesson(order, teachable, new Set(), "gone")).toBe("a1");
  });

  it("is undefined when every teachable lesson is complete", () => {
    expect(workingLesson(order, teachable, new Set(teachable), null)).toBeUndefined();
  });
});

describe("a lesson's files wait for its page", () => {
  const course = ["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8", "c9", "c10", "c11", "c12", "c13", "c14", "c15"];
  const all = new Set(course);

  it("holds the next lesson's files until its page is reached, after the previous lesson is done", () => {
    // Lesson 1 done, the learner still on page 1: the workspace keeps lesson 1.
    expect(deliveredLesson(course, all, "c2", "c1")).toBe("c1");
    // They move to page 2: lesson 2's files arrive.
    expect(deliveredLesson(course, all, "c2", "c2")).toBe("c2");
  });

  it("releases nothing past the first unfinished lesson, however far ahead the reading goes", () => {
    // Lessons 1 and 2 done, the learner skipped to page 15: lesson 3 is theirs, nothing later.
    const working = workingLesson(course, all, new Set(["c1", "c2"]), null);
    expect(working).toBe("c3");
    expect(deliveredLesson(course, all, working, "c15")).toBe("c3");
  });

  it("is nothing at all before the first lesson's page is opened", () => {
    expect(deliveredLesson(course, all, "c1", null)).toBeUndefined();
  });

  it("steps back over reading pages to the last lesson", () => {
    expect(deliveredLesson(order, teachable, "b1", "read")).toBe("a2");
  });
});

describe("reading reach", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() {
        return store.size;
      },
    } as Storage;
  });

  it("keeps the furthest page opened, and reading back never lowers it", () => {
    const course = ["c1", "c2", "c3"];
    expect(readingReach("py")).toBeNull();
    expect(noteReading("py", "c2", course)).toBe(true);
    expect(noteReading("py", "c1", course)).toBe(false);
    expect(readingReach("py")).toBe("c2");
    expect(noteReading("py", "c3", course)).toBe(true);
    expect(readingReach("py")).toBe("c3");
    expect(readingReach("rust")).toBeNull();
  });
});

describe("furthestPage", () => {
  it("takes the later page in course order", () => {
    const course = ["c1", "c2", "c3"];
    expect(furthestPage(course, "c1", "c3")).toBe("c3");
    expect(furthestPage(course, "c3", "c2")).toBe("c3");
    expect(furthestPage(course, null, "c2")).toBe("c2");
    expect(furthestPage(course, null, undefined)).toBeNull();
  });
});

describe("the lesson on show", () => {
  const done = (...ids: string[]) => new Set(ids);
  it("is the working lesson, wherever the reader is", () => {
    expect(displayedLesson(null, "l1", done())).toBe("l1");
    // Reading a hundred pages ahead never satisfies a gate, so lesson 1 stays.
    expect(displayedLesson("l1", "l1", done())).toBe("l1");
  });
  it("keeps a just-completed lesson with its closing until Next, then moves to the next working lesson", () => {
    expect(displayedLesson("l1", "l2", done("l1"))).toBe("l1");
    expect(displayedLesson("l2", "l2", done("l1"))).toBe("l2");
  });
  it("gives way at once when the shown lesson is not complete (a pack update or an adopted checkpoint)", () => {
    expect(displayedLesson("l1", "l5", done())).toBe("l5");
  });
  it("shows nothing of its own when no lesson is left to work", () => {
    expect(displayedLesson("l9", null, done("l9"))).toBeNull();
  });
});
