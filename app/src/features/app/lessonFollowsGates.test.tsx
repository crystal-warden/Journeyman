// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { act } from "react";
import { mount } from "../../a11y/axeRender";

// The lesson shown follows the learner's gates, never the page on screen: a learner who reads
// the whole book first is still on lesson 1 until its gates pass.
const asked: (string | undefined)[] = [];
vi.mock("../../flows/registry", () => ({
  flowForChapter: async (_pack: unknown, id: string | undefined) => {
    asked.push(id);
    return id ? { id, steps: [] } : null;
  },
  chapterIsTeachable: () => true,
}));
vi.mock("../../flows/useGuidedFlow", () => ({
  useGuidedFlow: () => ({
    steps: [],
    awaiting: [],
    current: null,
    isComplete: false,
    kernelAvailable: true,
    docHash: "",
    emit: async () => null,
    graph: null,
  }),
}));
vi.mock("../../ledger/useStudySession", () => ({ useStudySession: () => ({ record: () => {} }) }));
vi.mock("../../content/packLoader", () => ({
  loadLessonDetours: async () => ({ suggest: null, lock: null, lockBytes: null }),
  packQualifiedChapterId: (_p: unknown, id?: string) => id,
  progressChapterKey: (_p: unknown, id?: string) => `python:${id}`,
}));

import { useAppGuidedFlow } from "./useAppGuidedFlow";

const chapters = [
  { id: "lesson-1", title: "One" },
  { id: "lesson-2", title: "Two" },
  { id: "lesson-3", title: "Three" },
] as never[];
const pack = { manifest: { id: "python", files: { lessons_dir: "lessons" } }, contentBank: {} } as never;

type Hook = ReturnType<typeof useAppGuidedFlow>;
let hook: Hook;
const keep = (h: Hook) => {
  hook = h;
};
function Probe({ onHook }: { onHook: (h: Hook) => void }) {
  const h = useAppGuidedFlow({ pack, packState: { status: "ready" } as never, chapters });
  onHook(h);
  return <p>{h.activeFlow?.id ?? "none"}</p>;
}

describe("the lesson follows the gates, not the page", () => {
  it("reading ahead keeps lesson 1 on show, and says the page is not the lesson's", async () => {
    const { container, unmount } = await mount(<Probe onHook={keep} />);
    await act(async () => {
      hook.setLessonChapterId("lesson-1");
    });
    await act(async () => {
      hook.setActiveChapterIndex(2);
    });
    expect(container.textContent).toBe("lesson-1");
    expect(hook.currentChapter).toMatchObject({ id: "lesson-3" });
    expect(hook.lessonChapter).toMatchObject({ id: "lesson-1" });
    expect(hook.onLessonPage).toBe(false);
    expect(asked).not.toContain("lesson-3");
    await act(async () => {
      hook.setActiveChapterIndex(0);
    });
    expect(hook.onLessonPage).toBe(true);
    await unmount();
  });

  it("only the app moving the lesson (its gates passed) changes the lesson shown", async () => {
    const { container, unmount } = await mount(<Probe onHook={keep} />);
    await act(async () => {
      hook.setLessonChapterId("lesson-1");
    });
    await act(async () => {
      hook.setLessonChapterId("lesson-2");
    });
    expect(container.textContent).toBe("lesson-2");
    expect(hook.currentChapter).toMatchObject({ id: "lesson-1" });
    await unmount();
  });
});
