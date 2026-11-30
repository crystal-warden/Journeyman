// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { mount, violations } from "../../a11y/axeRender";
import { TerminalPanel } from "./TerminalPanel";
import { Library } from "../library/Library";
import { HOST_MODE_NOTICE, runsInHostMode, type ToolchainManifest } from "../../flows/toolchain";
import type { InstalledPack } from "../../content/packLoader";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const noop = () => {};
const confined: ToolchainManifest = { kind: "python", binary: "python3" };
const host: ToolchainManifest = { kind: "quill", binary: "quill", sandbox: { mode: "host" } };

describe("the host-mode notice", () => {
  it("is the toolchain's manifest and nothing else that turns it on", () => {
    expect(runsInHostMode(host)).toBe(true);
    expect(runsInHostMode({ ...confined, sandbox: { mode: "confined" } })).toBe(false);
    expect(runsInHostMode(confined)).toBe(false);
    expect(runsInHostMode(null)).toBe(false);
    expect(HOST_MODE_NOTICE).toBe("This pack runs your programs directly on this computer, without the sandbox.");
  });

  it("shows in the terminal while a host-mode pack is open, as a note a screen reader finds, and not otherwise", async () => {
    const on = await mount(<TerminalPanel terminalLines={[]} toolchain={host} />);
    const note = on.container.querySelector('[data-qa="host-mode-notice"]')!;
    expect(note.textContent).toBe(HOST_MODE_NOTICE);
    expect(note.getAttribute("role")).toBe("note");
    expect(await violations(on.container)).toEqual([]);
    await on.unmount();

    const off = await mount(<TerminalPanel terminalLines={[]} toolchain={confined} />);
    expect(off.container.querySelector('[data-qa="host-mode-notice"]')).toBeNull();
    await off.unmount();
  });

  it("shows on the pack's card in the library with the mode in its details, and only there for a host-mode pack", async () => {
    const packs: InstalledPack[] = [
      { id: "quill", name: "Quill", toolchain: "quill", sandbox: "host" },
      { id: "python", name: "Python", toolchain: "python", sandbox: "confined" },
    ];
    const { container, unmount } = await mount(
      <Library installedPacks={packs} currentPackId={null} onSelectPack={noop} onClose={noop} />,
    );
    const card = (id: string) => container.querySelector(`[data-qa="pack-card-${id}"]`)!;
    expect(card("quill").textContent).toContain(HOST_MODE_NOTICE);
    expect(container.querySelector('[data-qa="pack-sandbox-quill"]')?.textContent).toBe("No sandbox");
    expect(card("python").textContent).not.toContain(HOST_MODE_NOTICE);
    expect(container.querySelector('[data-qa="pack-sandbox-python"]')?.textContent).toBe("Sandboxed");
    expect(await violations(container)).toEqual([]);
    await unmount();
  });
});
