import { describe, it, expect } from "vitest";
import {
  getChapterPacing,
  getSrsState,
  logQuizAttempt,
  logReadingTime,
  migrateProgressToPack,
} from "./timeSeriesPacing";
import { progressChapterKey, type LoadedPack } from "../content/packLoader";

/**
 * Progress is scoped per pack. Chapter ids below are unique per test because the pacing store is a
 * module-level cache (its localStorage writes fail silently under the test runner, by design).
 */
const fakePack = (id: string, version = "1.0.0") => ({ manifest: { id, version } }) as unknown as LoadedPack;

describe("progress keys are pack-scoped and version-free", () => {
  it("is packId:chapterId, without the version the ledger id carries", () => {
    expect(progressChapterKey(fakePack("rust-book", "1.0.0"), "ch04")).toBe("rust-book:ch04");
    // a pack update keeps the key, so progress survives it
    expect(progressChapterKey(fakePack("rust-book", "1.1.0"), "ch04")).toBe("rust-book:ch04");
    expect(progressChapterKey(null, "ch04")).toBe("ch04");
  });
});

describe("pacing and spaced repetition are scoped per pack", () => {
  it("reading one pack does not change another pack's review cadence", () => {
    const b = "pack-b:scope-ch1";
    const before = getChapterPacing(b).cycleDiameterDays;
    logReadingTime("pack-a:scope-ch1", 7200); // two hours in a different pack
    logReadingTime("pack-a:scope-ch2", 60);
    expect(getChapterPacing(b).cycleDiameterDays).toBe(before);
    // ...while the same pack's own reading does widen it
    logReadingTime("pack-b:scope-ch2", 3600);
    expect(getChapterPacing(b).cycleDiameterDays).toBeGreaterThan(before);
  });

  it("re-keys only the loaded pack's own bare chapter ids, and is idempotent", () => {
    logReadingTime("mig-ch1", 30);
    logQuizAttempt("mig-ch1", "q1", "good", 1000);
    logQuizAttempt("other-pack-chapter", "q1", "good", 1000);
    expect(getSrsState("mig-ch1", "q1")).not.toBeNull();

    const moved = migrateProgressToPack("rust-book", ["mig-ch1"]);
    expect(moved).toBeGreaterThanOrEqual(3); // reading event, quiz event, srs record
    expect(getSrsState("mig-ch1", "q1")).toBeNull();
    expect(getSrsState("rust-book:mig-ch1", "q1")).not.toBeNull();
    expect(getChapterPacing("rust-book:mig-ch1").totalActiveSeconds).toBe(30);
    // a chapter this pack does not contain is left alone
    expect(getSrsState("other-pack-chapter", "q1")).not.toBeNull();
    // running again moves nothing
    expect(migrateProgressToPack("rust-book", ["mig-ch1"])).toBe(0);
  });
});
