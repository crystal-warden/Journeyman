// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { mount } from "../../a11y/axeRender";
import { MentorText } from "./MentorText";
import { mentorSegments, mentorShownText } from "./mentorMarks";

describe("the mentor's Markdown is drawn, never shown raw", () => {
  it("splits fenced code from prose, with an unclosed fence running to the end", () => {
    expect(mentorSegments("Try this:\n```python\nprint(1)\n```\nThen run it.")).toEqual([
      { kind: "text", text: "Try this:" },
      { kind: "code", code: "print(1)" },
      { kind: "text", text: "Then run it." },
    ]);
    expect(mentorSegments("Start:\n```\nx = 1")).toEqual([
      { kind: "text", text: "Start:" },
      { kind: "code", code: "x = 1" },
    ]);
    expect(mentorSegments("No code here.")).toEqual([{ kind: "text", text: "No code here." }]);
  });

  it("bolds and codes inline marks, leaves lone asterisks, and never turns text into markup", async () => {
    const { container, unmount } = await mount(
      <MentorText text={"A socket connects to an **address** and a `port`. 2 * 3 is <b>six</b>."} />,
    );
    expect(container.querySelector("strong")?.textContent).toBe("address");
    expect(container.querySelector("code")?.textContent).toBe("port");
    expect(container.textContent).not.toContain("**");
    expect(container.textContent).toContain("2 * 3 is <b>six</b>.");
    expect(container.querySelector("b")).toBeNull();
    await unmount();
  });

  it("reads a fenced block as code, the way lesson code is read", async () => {
    const { container, unmount } = await mount(<MentorText text={"```python\nprint('hi')\n```"} />);
    expect(container.querySelector("pre")?.textContent).toContain("print('hi')");
    expect(container.textContent).not.toContain("```");
    await unmount();
  });

  it("copying the whole answer matches it once its marks are drawn, so it is not called an excerpt", () => {
    expect(mentorShownText("Use **bold** and `x`:\n```\nprint(1)\n```\nDone.")).toBe(
      "Use bold and x:\nprint(1)\nDone.",
    );
  });
});
