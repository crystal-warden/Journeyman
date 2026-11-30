// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, useEffect } from "react";
import { mount } from "../../a11y/axeRender";
import type { InstalledPack, LoadedPack } from "../../content/packLoader";
import { useAppPackManager } from "./useAppPackManager";

let installed: InstalledPack[] = [];
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.0" }));
vi.mock("../../utils/semanticRagTauri", () => ({ setRetrievalSource: () => {} }));
vi.mock("../../content/packLoader", async (actual) => ({
  ...(await actual<typeof import("../../content/packLoader")>()),
  discoverInstalledPacks: async () => installed,
  loadPack: async (id: string) => ({
    status: "ready",
    pack: {
      manifest: { id, name: id, version: "1.0.0", files: { corpus: "c.json" } },
      baseUrl: `/packs/${id}`,
      chapters: [],
      contentBank: {},
    } as unknown as LoadedPack,
  }),
}));

type Manager = ReturnType<typeof useAppPackManager>;
let mgr: Manager;
const report = (m: Manager) => {
  mgr = m;
};
function Probe({ onRender }: { onRender: (m: Manager) => void }) {
  const m = useAppPackManager();
  useEffect(() => onRender(m));
  return null;
}
const pack = (id: string): InstalledPack => ({ id, name: id, baseUrl: `jmpack://localhost/${id}` });
const settle = () => act(async () => {});

beforeEach(() => {
  localStorage.clear();
});

describe("removing the open pack", () => {
  it("closes it and shows the Library with nothing open, even when one pack is left", async () => {
    installed = [pack("python"), pack("rust-book")];
    localStorage.setItem("journeyman.lastPack", "python");
    const { unmount } = await mount(<Probe onRender={report} />);
    await settle();
    expect(mgr.packState.status).toBe("ready");
    expect(mgr.pack?.manifest.id).toBe("python");
    // python is removed; one pack is left, which would otherwise open by itself.
    installed = [pack("rust-book")];
    localStorage.removeItem("journeyman.lastPack");
    await act(async () => mgr.closePack());
    await settle();
    expect(mgr.packState.status).toBe("none");
    expect(mgr.isLibraryOpen).toBe(true);
    expect(mgr.installedPacks.map((p) => p.id)).toEqual(["rust-book"]);
    // Choosing a pack opens it as before.
    await act(async () => mgr.setPackOverride("rust-book"));
    await settle();
    expect(mgr.pack?.manifest.id).toBe("rust-book");
    await unmount();
  });

  it("with no pack left, ends in the empty shell that offers to install one", async () => {
    installed = [pack("python")];
    const { unmount } = await mount(<Probe onRender={report} />);
    await settle();
    expect(mgr.pack?.manifest.id).toBe("python");
    installed = [];
    await act(async () => mgr.closePack());
    await settle();
    expect(mgr.packState.status).toBe("none");
    expect(mgr.packState.status === "none" && mgr.packState.reason).toContain("No content pack is installed");
    expect(mgr.installedPacks).toEqual([]);
    await unmount();
  });

  it("removing another pack only lists the packs again, and the open one stays open", async () => {
    installed = [pack("python"), pack("rust-book")];
    localStorage.setItem("journeyman.lastPack", "python");
    const { unmount } = await mount(<Probe onRender={report} />);
    await settle();
    installed = [pack("python")];
    await act(async () => mgr.reloadPacks());
    await settle();
    expect(mgr.pack?.manifest.id).toBe("python");
    expect(mgr.installedPacks.map((p) => p.id)).toEqual(["python"]);
    await unmount();
  });
});
