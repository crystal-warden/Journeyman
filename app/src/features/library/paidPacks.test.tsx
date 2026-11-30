// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act } from "react";
import { mount } from "../../a11y/axeRender";
import { Library } from "./Library";
import { PackInstallModal } from "./PackInstallModal";
import { hasPaidPacks, type CapabilitiesManifest } from "../../hooks/useCapabilities";
import type { InstalledPack } from "../../content/packLoader";
import appSrc from "../../App.tsx?raw";
import cargoToml from "../../../src-tauri/Cargo.toml?raw";
import libRs from "../../../src-tauri/src/lib.rs?raw";
import packModRs from "../../../src-tauri/src/pack/mod.rs?raw";

/**
 * Paid packs are a build option the release build leaves out. With it off the window offers no activation, purchase or
 * sold separately step, never asks the backend for an activation, and treats no pack as locked.
 */
const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

const python: InstalledPack = { id: "python", name: "Python", version: "1.0.0", baseUrl: "jmpack://localhost/python" };
const noop = () => {};
const asked = (cmd: string) => invoke.mock.calls.some((c) => c[0] === cmd);

beforeEach(() => {
  invoke.mockReset();
  localStorage.clear();
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "get_pack_activation") return { pack_id: "python", purchase_email: "buyer@example.com" };
    if (cmd === "pack_sold_separately") return true;
    if (cmd === "install_pack_from_file") return "python";
    return null;
  });
});

describe("the build fact", () => {
  it("is off unless the backend says it is on, which fails closed while the capabilities load", () => {
    const base = {} as CapabilitiesManifest;
    expect(hasPaidPacks(base)).toBe(false);
    expect(hasPaidPacks({ ...base, paid_packs: false })).toBe(false);
    expect(hasPaidPacks({ ...base, paid_packs: true })).toBe(true);
  });
});

describe("the Library", () => {
  it("shows no license line and asks for no activation in a build without paid packs", async () => {
    const { container, unmount } = await mount(
      <Library installedPacks={[python]} currentPackId={null} onSelectPack={noop} onClose={noop} />,
    );
    await act(async () => {});
    expect(asked("get_pack_activation")).toBe(false);
    expect(container.textContent).not.toContain("Licensed to");
    await unmount();
  });

  it("reads each activation and shows the license line in a build with paid packs", async () => {
    const { container, unmount } = await mount(
      <Library installedPacks={[python]} currentPackId={null} onSelectPack={noop} onClose={noop} paidPacks />,
    );
    await act(async () => {});
    expect(asked("get_pack_activation")).toBe(true);
    expect(container.textContent).toContain("Licensed to buyer@example.com");
    await unmount();
  });
});

describe("installing a pack", () => {
  async function install(paidPacks: boolean) {
    const m = await mount(<PackInstallModal isOpen onClose={noop} onInstalled={noop} paidPacks={paidPacks} />);
    const input = m.container.querySelector<HTMLInputElement>('[data-qa="pack-file-path"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "/tmp/python.jmpack");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => m.container.querySelector<HTMLButtonElement>('[data-qa="pack-install-verify"]')!.click());
    await act(async () => {});
    return m;
  }

  it("never asks whether the pack is sold and shows no activation step without paid packs", async () => {
    const { container, unmount } = await install(false);
    expect(asked("install_pack_from_file")).toBe(true);
    expect(asked("pack_sold_separately")).toBe(false);
    expect(container.textContent).not.toContain("Product Activation");
    expect(container.textContent).not.toContain("Gumroad");
    expect(container.textContent).not.toContain("Activate License");
    await unmount();
  });

  it("asks for a license key for a pack sold separately in a build with paid packs", async () => {
    const { container, unmount } = await install(true);
    expect(asked("pack_sold_separately")).toBe(true);
    expect(container.textContent).toContain("Product Activation");
    await unmount();
  });
});

describe("the window and the backend", () => {
  it("lock no chapter and offer no unlock without paid packs, while keeping the paid pack code", () => {
    expect(appSrc).toContain("lockedChapterIds(chapters, pack?.manifest.sample, activated, paidPacks)");
    expect(appSrc).toContain(
      "usePackActivation(pack?.manifest.id ?? null, storeBuild, paidPacks, packMgr.isLibraryOpen)",
    );
    expect(appSrc).toContain("paidPacks={paidPacks}");
  });

  it("register no activation or purchase command in a build without the paid-packs feature", () => {
    const registered = libRs.slice(libRs.indexOf("pack::activate_pack_online") - 200);
    for (const command of [
      "activate_pack_online",
      "activate_pack_offline",
      "get_pack_activation",
      "pack_sold_separately",
    ]) {
      const at = registered.indexOf(`pack::${command},`);
      expect(at, command).toBeGreaterThan(0);
      expect(registered.slice(Math.max(0, at - 80), at), command).toContain('feature = "paid-packs"');
    }
    expect(libRs).toMatch(/feature = "paid-packs", feature = "app-store"\)\)\]\s+pack::store_purchase,/);
    expect(packModRs).toMatch(/feature = "paid-packs", not\(feature = "app-store"\)\)\)\]\s+pub mod licensing;/);
    expect(packModRs).toMatch(/feature = "paid-packs", feature = "app-store"\)\)\]\s+pub mod store_purchase;/);
  });

  it("leave the feature out of the default features", () => {
    const defaults = cargoToml.match(/^default = \[(.*)\]/m)![1];
    expect(defaults).not.toContain("paid-packs");
    expect(cargoToml).toMatch(/^paid-packs = \[\]/m);
  });
});
