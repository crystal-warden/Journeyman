// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { mount } from "../../a11y/axeRender";
import { PracticeRecordPanel } from "./PracticeRecordPanel";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

describe("the practice record for a pack with no lessons", () => {
  it("says nothing about lessons, and still does for a pack that has them", async () => {
    const plain = await mount(<PracticeRecordPanel hasLessons={false} />);
    expect(plain.container.textContent).not.toMatch(/lesson/i);
    await plain.unmount();
    const withLessons = await mount(<PracticeRecordPanel />);
    expect(withLessons.container.textContent).toMatch(/lesson/i);
    await withLessons.unmount();
  });
});
