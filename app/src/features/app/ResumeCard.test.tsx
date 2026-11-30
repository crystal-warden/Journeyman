import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { ResumeCard } from "./ResumeCard";
import { hadPlace } from "../../portfolio/workingLesson";
import appSrcRaw from "../../App.tsx?raw";

// Read with its whitespace folded, so a formatter's line breaks do not change what the test sees.
const appSrc = appSrcRaw.replace(/\s+/g, " ");

describe("pick up where you left off", () => {
  it("names the lesson and the step, with one button to go there and a way to dismiss it", () => {
    const html = renderToString(
      <ResumeCard
        place={{ lesson: "3.4 Totals", step: { n: 2, of: 4, title: "Write the loader" } }}
        onGo={() => {}}
        onDismiss={() => {}}
      />,
    ).replace(/<!-- -->/g, "");
    expect(html).toContain('role="note" aria-label="Pick up where you left off"');
    expect(html).toContain("<strong>Pick up where you left off:</strong> 3.4 Totals, step 2 of 4: Write the loader.");
    expect(html).toContain("Go there");
    expect(html).toContain("Not now");
    expect(
      renderToString(<ResumeCard place={{ lesson: "3.4 Totals" }} onGo={() => {}} onDismiss={() => {}} />).replace(
        /<!-- -->/g,
        "",
      ),
    ).toContain("</strong> 3.4 Totals.");
  });

  it("is read in App as a plain reading place when the pack has no lessons", () => {
    expect(appSrc).toMatch(/if \(hasLessons\) focusLesson\(\); else showReaderTab\("reader"\)/);
    expect(appSrc).toMatch(/const resumeStep = hasLessons &&/);
    expect(appSrc).toMatch(/"lesson\.conceptMap": hasLessons &&/);
  });

  it("is never shown on a first run", () => {
    expect(hadPlace(null, "intro", 0)).toBe(false);
    // Opened once, and no further than the first page.
    expect(hadPlace("intro", "intro", 0)).toBe(false);
    expect(hadPlace("tut-03", "intro", 0)).toBe(true);
    expect(hadPlace("intro", "intro", 1)).toBe(true);
  });

  it("is read as the pack opens, and waits for the getting-started note", () => {
    expect(appSrc).toMatch(/resume: hadPlace\(readingReach\(pack\.manifest\.id\)/);
    expect(appSrc).toMatch(/openedWith\?\.resume && !openedWith\.dismissed && !showWelcome/);
    // The first-run banner is gone once any lesson is complete, "Got it" pressed or not.
    expect(appSrc).toMatch(/const showWelcome = prefs\.showWelcome && chapterStatus\.completed\.size === 0;/);
    expect(appSrc).toMatch(/<WelcomeBanner show=\{showWelcome\}/);
  });
});
