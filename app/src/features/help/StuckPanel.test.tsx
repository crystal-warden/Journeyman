import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { RollbackRung, StuckPanel } from "./StuckPanel";
import stuckPanelSrc from "./StuckPanel.tsx?raw";

const base = {
  step: { id: "write", title: "Total the week", text: "Add up the week's units.", hints: [] },
  chapters: [],
  currentChapterId: "tut-04",
  labelFor: () => "",
  explanations: [],
  onReadChapter: () => {},
  earlier: [],
  onOpenFile: () => {},
  mentorReady: false,
  onAskMentor: () => {},
};
const offer = {
  when: "25 Oct 2026, 10:15",
  lesson: "3.4 Totals",
  files: 3,
  start: async () => ({ archive: "archive/rollback-20261025-101500/" }),
};

describe("rolling back to the learner's last working version", () => {
  it("is offered only when the learner has one", () => {
    expect(renderToString(<StuckPanel {...base} />)).not.toContain("stuck-rollback");
    const html = renderToString(<StuckPanel {...base} rollback={offer} />);
    expect(html).toContain('data-qa="stuck-rollback"');
    expect(html).toContain("Roll back to your last working version");
  });

  it("says what is restored and from when, and that the current files are archived first", () => {
    // Text only, without React's markers between interpolated parts.
    const html = renderToString(<RollbackRung {...offer} />).replace(/<!-- -->/g, "");
    expect(html).toContain("Your tests last all passed on 25 Oct 2026, 10:15, in 3.4 Totals.");
    expect(html).toContain("put the 3 files you wrote back the way you had them then");
    expect(html).toMatch(/copied into the <code>archive<\/code> folder in your workspace first/);
  });

  it("asks in the panel, and the learner can keep their files", () => {
    const html = renderToString(<RollbackRung {...offer} initial="confirm" />);
    expect(html).toContain('role="group"');
    expect(html).toContain("Yes, roll back");
    expect(html).toContain("Keep my files");
    expect(html).toContain("The pack&#x27;s tests stay as they are.");
  });

  it("names the folder the current files went to, once done", () => {
    const html = renderToString(<RollbackRung {...offer} initial={{ archive: "archive/rollback-20261025-101500/" }} />);
    expect(html).toMatch(/role="status"[^>]*>.*archive\/rollback-20261025-101500\//);
    expect(renderToString(<RollbackRung {...offer} initial={{ archive: null }} />)).toContain("nothing changed");
  });

  it("is confirmed in the page, never with a browser dialog", () => {
    expect(stuckPanelSrc).not.toMatch(/window\.confirm|\bconfirm\(/);
  });
});

describe("the Read this links", () => {
  it("each carry a stable data-qa id the QA bridge can press", () => {
    const chapters = [
      { id: "tut-07", title: "Totals and weekly units", content: "Add up the week's units with a loop and a total." },
      { id: "tut-09", title: "Looping over weekly units", content: "Total the week by looping over units." },
    ];
    const html = renderToString(<StuckPanel {...base} chapters={chapters} labelFor={(c) => c.title} />);
    expect(html).toContain('data-qa="stuck-reading"');
    expect(html).toContain('data-qa="stuck-read-tut-07"');
    expect(html).toContain('data-qa="stuck-read-tut-09"');
  });
});
