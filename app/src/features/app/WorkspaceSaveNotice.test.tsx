// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { mount, violations } from "../../a11y/axeRender";
import { WorkspaceSaveNotice } from "./WorkspaceSaveNotice";
import {
  clearAllSaveFailures,
  clearSaveFailure,
  clearSaveFailuresUnder,
  reportSaveFailure,
  setSaveRetry,
} from "./workspaceSaveFailures";

afterEach(() => {
  clearAllSaveFailures();
  setSaveRetry(null);
  document.body.innerHTML = "";
});

describe("the notice for a file that could not be saved", () => {
  it("shows nothing while every file is saved", async () => {
    const { container, unmount } = await mount(<WorkspaceSaveNotice />);
    expect(container.querySelector('[data-qa="workspace-save-notice"]')).toBeNull();
    await unmount();
  });

  it("is an alert that names the file and the reason, says the text is kept, and cannot be dismissed", async () => {
    const { container, unmount } = await mount(<WorkspaceSaveNotice />);
    await act(async () =>
      reportSaveFailure(
        "src/main.py",
        "src/main.py was not saved: the disk is full. Free some space and save again. The copy on disk is unchanged.",
      ),
    );
    const notice = container.querySelector('[data-qa="workspace-save-notice"]')!;
    expect(notice.getAttribute("role")).toBe("alert");
    expect(notice.textContent).toContain("src/main.py was not saved: the disk is full");
    expect(notice.textContent).toContain("What you typed is still in the editor.");
    expect([...notice.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Try again"]);
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("stays until the file is written, then goes", async () => {
    const { container, unmount } = await mount(<WorkspaceSaveNotice />);
    await act(async () => reportSaveFailure("a.py", "disk"));
    await act(async () => reportSaveFailure("b.py", "disk"));
    expect(container.querySelectorAll(".workspace-save-failure")).toHaveLength(2);
    await act(async () => clearSaveFailure("a.py"));
    expect(container.querySelectorAll(".workspace-save-failure")).toHaveLength(1);
    await act(async () => clearSaveFailuresUnder("b.py"));
    expect(container.querySelector('[data-qa="workspace-save-notice"]')).toBeNull();
    await unmount();
  });

  it("calls the registered retry from its button", async () => {
    let tried = 0;
    setSaveRetry(() => {
      tried++;
    });
    const { container, unmount } = await mount(<WorkspaceSaveNotice />);
    await act(async () => reportSaveFailure("a.py", "disk"));
    await act(async () => {
      (container.querySelector("button") as HTMLButtonElement).click();
    });
    expect(tried).toBe(1);
    await unmount();
  });
});
