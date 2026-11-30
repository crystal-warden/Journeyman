import { describe, it, expect } from "vitest";
import tauriConf from "../../../src-tauri/tauri.conf.json";
import metainfo from "../../../src-tauri/packaging/linux/com.crystalwarden.journeyman.metainfo.xml?raw";
import wingetVersion from "../../../src-tauri/packaging/winget/CrystalWardenLabs.Journeyman.yaml?raw";
import wingetInstaller from "../../../src-tauri/packaging/winget/CrystalWardenLabs.Journeyman.installer.yaml?raw";
import wingetLocale from "../../../src-tauri/packaging/winget/CrystalWardenLabs.Journeyman.locale.en-US.yaml?raw";

// The AppStream metadata a software centre reads. It is validated by hand with
// `appstreamcli validate`; these pin what a release could otherwise leave stale.
const INSTALLED_AT = "/usr/share/metainfo/com.crystalwarden.journeyman.metainfo.xml";
const SOURCE = "packaging/linux/com.crystalwarden.journeyman.metainfo.xml";

describe("the Linux AppStream metadata", () => {
  it("is the app's own component, named by the bundle identifier", () => {
    expect(metainfo).toContain(`<id>${tauriConf.identifier}</id>`);
    expect(metainfo).toContain(`<launchable type="desktop-id">${tauriConf.productName}.desktop</launchable>`);
  });

  it("lists the version being built as its newest release", () => {
    const first = metainfo.match(/<release version="([^"]+)"/);
    expect(first?.[1]).toBe(tauriConf.version);
  });

  it("is installed by both the deb and the rpm", () => {
    expect(tauriConf.bundle.linux.deb.files[INSTALLED_AT]).toBe(SOURCE);
    expect(tauriConf.bundle.linux.rpm.files[INSTALLED_AT]).toBe(SOURCE);
  });

  // The release bundles no journeyman-bwrap program (the app uses the system's bwrap), so the deb installs no AppArmor
  // profile for one and has no script to load it. The profile stays in the source tree for a build that bundles a copy.
  it("has the deb install no AppArmor profile and run no script for one", () => {
    const deb = tauriConf.bundle.linux.deb as Record<string, unknown>;
    expect(Object.keys(tauriConf.bundle.linux.deb.files)).toEqual([INSTALLED_AT]);
    expect(deb.postInstallScript).toBeUndefined();
    expect(deb.preRemoveScript).toBeUndefined();
  });

  it("names the categories Education and Development", () => {
    expect(metainfo).toContain("<category>Education</category>");
    expect(metainfo).toContain("<category>Development</category>");
  });
});

// The winget manifest draft: three files that must agree with each other
// and with the version being built, and whose download address and digest a release fills in.
describe("the winget manifest draft", () => {
  const manifests = { version: wingetVersion, installer: wingetInstaller, defaultLocale: wingetLocale };
  const field = (text: string, name: string) => text.match(new RegExp(`^${name}: (.+)$`, "m"))?.[1];

  it("names one package and the version being built in each of its three files", () => {
    for (const [type, text] of Object.entries(manifests)) {
      expect(field(text, "PackageIdentifier")).toBe("CrystalWardenLabs.Journeyman");
      expect(field(text, "PackageVersion")).toBe(tauriConf.version);
      expect(field(text, "ManifestType")).toBe(type);
      expect(field(text, "ManifestVersion")).toBe(field(wingetVersion, "ManifestVersion"));
    }
  });

  it("installs the NSIS setup program, with the address and digest left for the release to fill", () => {
    expect(field(wingetInstaller, "InstallerType")).toBe("nullsoft");
    expect(field(wingetInstaller, "ProductCode")).toBe(tauriConf.productName);
    expect(wingetInstaller).toContain("InstallerUrl: __INSTALLER_URL__");
    expect(wingetInstaller).toContain("InstallerSha256: __INSTALLER_SHA256__");
  });
});
