// @vitest-environment jsdom
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "../../a11y/axeRender";
import { focusAfterSetupClose } from "../../a11y/panelFocus";
import { SetupScreen } from "./SetupScreen";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

/** The setup as App wires it: closed by its onFinish, which then places focus; a main region and a lesson heading behind it. */
function Shell() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <main role="main" tabIndex={-1} aria-label="Workspace">
        <button type="button" data-qa="lesson-toggle">
          Lesson: Totals
        </button>
      </main>
      {open && (
        <SetupScreen
          theme="dark"
          setTheme={() => {}}
          fontSize="normal"
          setFontSize={() => {}}
          mentor="edition-none"
          model={{ name: "Qwen3-4B", size: "2.5 GB" }}
          status={null}
          isDownloading={false}
          downloadPercent={null}
          downloadComplete={false}
          downloadError={null}
          onDownload={() => {}}
          onFinish={(start) => {
            setOpen(false);
            focusAfterSetupClose(start);
          }}
        />
      )}
    </>
  );
}

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(name)) as HTMLButtonElement;
const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 120));
  });
const toLastStep = () =>
  act(async () => {
    button("Skip this step").click();
  });
const escape = () =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });

afterEach(() => {
  document.body.innerHTML = "";
});

describe("where focus lands when the first-run setup closes", () => {
  it("goes to the lesson heading after Start the first lesson", async () => {
    const m = await mount(<Shell />);
    await toLastStep();
    await act(async () => {
      button("Start the first lesson").click();
    });
    await settle();
    expect(document.activeElement?.getAttribute("data-qa")).toBe("lesson-toggle");
    await m.unmount();
  });

  it("goes to the main region after Finish on the first launch, when nothing had focus before", async () => {
    const m = await mount(<Shell />);
    await toLastStep();
    await act(async () => {
      button("Finish").click();
    });
    await settle();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.tagName).toBe("MAIN");
    await m.unmount();
  });

  it("goes to the main region after Escape on the first launch", async () => {
    const m = await mount(<Shell />);
    await escape();
    await settle();
    expect(document.querySelector("[data-qa='setup-screen']")).toBeNull();
    expect(document.activeElement?.tagName).toBe("MAIN");
    await m.unmount();
  });

  it("returns to the control that had focus before, after Finish or Escape, when Run Setup Again opened it", async () => {
    for (const how of ["Finish", "Escape"]) {
      document.body.innerHTML = "";
      const opener = document.createElement("button");
      document.body.appendChild(opener);
      opener.focus();
      const m = await mount(<Shell />);
      if (how === "Finish") {
        await toLastStep();
        await act(async () => {
          button("Finish").click();
        });
      } else await escape();
      await settle();
      expect(document.activeElement).toBe(opener);
      await m.unmount();
    }
  });
});
