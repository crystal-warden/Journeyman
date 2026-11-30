// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { mount, violations } from "../../a11y/axeRender";
import { invoke } from "@tauri-apps/api/core";
import { NetworkFiltersNotice, NetworkFiltersSettings } from "./NetworkFilters";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const flush = () => act(async () => {});

function backend(over: Record<string, unknown>) {
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    const v = over[cmd];
    if (v instanceof Error) throw v.message;
    return (v ?? null) as never;
  });
}

afterEach(() => {
  vi.mocked(invoke).mockReset();
  document.body.innerHTML = "";
});

describe("the network filters notice", () => {
  it("is a status that says what is missing, what still holds, and how to add it later", async () => {
    backend({ network_filters_notice: "missing" });
    const { container, unmount } = await mount(<NetworkFiltersNotice />);
    await flush();
    const notice = container.querySelector('[data-qa="network-filters-notice"]')!;
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.textContent).toContain("Windows already keeps them off the network");
    expect(notice.textContent).toContain("wincage.exe --install-filters");
    expect([...notice.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Add the filters", "Not now"]);
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("is absent when nothing is owed (filters in place, another OS, or already shown)", async () => {
    backend({ network_filters_notice: null });
    const { container, unmount } = await mount(<NetworkFiltersNotice />);
    await flush();
    expect(container.querySelector('[data-qa="network-filters-notice"]')).toBeNull();
    await unmount();
  });

  it("is answered once: Not now records it and removes the notice", async () => {
    backend({ network_filters_notice: "unknown" });
    const { container, unmount } = await mount(<NetworkFiltersNotice />);
    await flush();
    const notNow = [...container.querySelectorAll("button")].find((b) => b.textContent === "Not now")!;
    await act(async () => notNow.click());
    expect(container.querySelector('[data-qa="network-filters-notice"]')).toBeNull();
    expect(vi.mocked(invoke)).toHaveBeenCalledWith("network_filters_notice_answered");
    await unmount();
  });

  it("stays, with the reason, when the approval is declined", async () => {
    backend({
      network_filters_notice: "missing",
      install_network_filters: new Error("administrator approval was declined"),
    });
    const { container, unmount } = await mount(<NetworkFiltersNotice />);
    await flush();
    const add = [...container.querySelectorAll("button")].find((b) => b.textContent === "Add the filters")!;
    await act(async () => add.click());
    const notice = container.querySelector('[data-qa="network-filters-notice"]')!;
    expect(notice.textContent).toContain("administrator approval was declined");
    expect(vi.mocked(invoke)).not.toHaveBeenCalledWith("network_filters_notice_answered");
    await unmount();
  });
});

describe("the Settings row", () => {
  it("is absent unless the filters are missing or unreadable", async () => {
    for (const status of ["in_place", "not_applicable", "not_offered", null]) {
      backend({ network_filters_status: status });
      const { container, unmount } = await mount(<NetworkFiltersSettings />);
      await flush();
      expect(container.textContent).toBe("");
      await unmount();
    }
  });

  it("offers the button when missing, and drops the row once they are added", async () => {
    backend({ network_filters_status: "missing", install_network_filters: "The network filters are installed." });
    const { container, unmount } = await mount(<NetworkFiltersSettings />);
    await flush();
    expect(container.querySelector("h3")?.textContent).toBe("Network protection");
    expect(await violations(container)).toEqual([]);
    await act(async () => container.querySelector("button")!.click());
    expect(container.textContent).toBe("");
    await unmount();
  });
});
