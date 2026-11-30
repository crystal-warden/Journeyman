// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { mount } from "../../a11y/axeRender";

// Asking for the witness key makes it the first time, so drawing the Practice Record must not ask for it. The key is the
// backend's file now (witnessKey.ts); it was once a WebCrypto key whose read asked macOS for the keychain password.
const reads = vi.fn();
vi.mock("../../ledger/witnessKey", () => ({
  witnessKey: async () => {
    reads();
    throw new Error("not in this test");
  },
  keyFingerprint: async () => "00000000",
}));

import { CountersignSection } from "./CountersignSection";

describe("the countersign section", () => {
  it("does not read the witness key until someone opens a signing request", async () => {
    const { container, unmount } = await mount(<CountersignSection recordsLength={0} />);
    expect(container.textContent).toContain("Countersign someone's record");
    expect(reads).not.toHaveBeenCalled();
    await unmount();
  });
});
