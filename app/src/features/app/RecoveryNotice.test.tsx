// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { invoke } from "@tauri-apps/api/core";
import { mount, violations } from "../../a11y/axeRender";
import { RecoveryNotice } from "./RecoveryNotice";
import { dismissRecoveryNotices, loadRecoveryNotices, recoveryNotices } from "./recoveryNotices";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => []) }));

const SET_ASIDE = {
  what: "your progress",
  message:
    "The guard_trail record was damaged (EOF while parsing a list). It was set aside as guard_trail.json.corrupt-1762364400 and that part of your progress starts empty; everything else loaded normally.",
};

beforeEach(() => vi.mocked(invoke).mockResolvedValue([]));
afterEach(() => {
  dismissRecoveryNotices();
  vi.mocked(invoke).mockReset();
  document.body.innerHTML = "";
});

describe("the notice for a damaged file the app set aside", () => {
  it("shows nothing when nothing was damaged", async () => {
    await loadRecoveryNotices();
    const { container, unmount } = await mount(<RecoveryNotice />);
    expect(container.querySelector('[data-qa="recovery-notice"]')).toBeNull();
    await unmount();
  });

  it("says which part, what was done and that the rest loaded, once, and can be dismissed", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([SET_ASIDE]);
    const { container, unmount } = await mount(<RecoveryNotice />);
    await act(async () => {
      await loadRecoveryNotices();
    });
    const notice = container.querySelector('[data-qa="recovery-notice"]')!;
    expect(notice.getAttribute("role")).toBe("alert");
    expect(notice.textContent).toContain("guard_trail record was damaged");
    expect(notice.textContent).toContain("set aside as guard_trail.json.corrupt-");
    expect(await violations(container)).toEqual([]);
    // The backend hands a notice over once, so asking again adds nothing.
    await act(async () => {
      await loadRecoveryNotices();
    });
    expect(recoveryNotices()).toHaveLength(1);
    await act(async () => {
      (notice.querySelector("button") as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-qa="recovery-notice"]')).toBeNull();
    await unmount();
  });

  it("shows nothing, and does not fail, where there is no backend", async () => {
    vi.mocked(invoke).mockRejectedValue(new Error("no tauri"));
    await expect(loadRecoveryNotices()).resolves.toBeUndefined();
    expect(recoveryNotices()).toEqual([]);
  });
});
