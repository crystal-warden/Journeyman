// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import appSrc from "../../App.tsx?raw";
import licenseFile from "../../../../LICENSE?raw";
import noticesFile from "../../../src-tauri/THIRD_PARTY_NOTICES.txt?raw";
import tauriConf from "../../../src-tauri/tauri.conf.json?raw";
import { mount, violations } from "../../a11y/axeRender";
import { menuActions, MENU_TABLE } from "../../menu/menuTable";
import { helpActions } from "./helpActions";
import { AboutModal } from "./AboutModal";
import { DOCS, PUBLISHER } from "./legalDocs";

vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.2.3" }));

const noop = () => {};
/** Let the dialog's version and the lazily loaded texts arrive. */
const settle = async () => {
  for (let i = 0; i < 5; i++)
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
};
const button = (container: HTMLElement, name: RegExp) =>
  [...container.querySelectorAll("button")].find((b) => name.test(b.textContent ?? "")) as HTMLButtonElement;

describe("Help > About and Legal Notices", () => {
  it("is a Help menu item in every build, and in the toolbar's Help menu", () => {
    const item = menuActions().find((a) => a.id === "help.about");
    expect(item?.label).toBe("About and Legal Notices…");
    expect(item?.path).toBe("Help");
    expect(menuActions(MENU_TABLE, { storeBuild: true }).map((a) => a.id)).toContain("help.about");
    expect(helpActions({}, false).map((a) => a.id)).toContain("help.about");
    expect(helpActions({}, true).map((a) => a.id)).toContain("help.about");
    expect(helpActions({}, false).map((a) => a.id)).toContain("help.about");
  });

  it("opens the About dialog", () => {
    expect(appSrc).toContain('"help.about": () => setAboutOpen(true)');
    expect(appSrc).toContain("{aboutOpen && <AboutModal onClose={() => setAboutOpen(false)} />}");
  });
});

describe("the About dialog", () => {
  it("is a labelled modal dialog with a named close button, and a section for each of the four texts", () => {
    const html = renderToStaticMarkup(<AboutModal onClose={noop} />);
    expect(html).toMatch(/role="dialog"[^>]*aria-modal="true"[^>]*aria-labelledby="about-title"/);
    expect(html).toContain('<h2 id="about-title" class="settings-title">About Journeyman</h2>');
    expect(html).toContain('aria-label="Close About Journeyman"');
    expect(DOCS.map((d) => d.title)).toEqual(["Licence", "Third-party notices", "Privacy notice", "AI notice"]);
    for (const d of DOCS) expect(html).toContain(`<h3 id="about-${d.id}">${d.title}</h3>`);
    expect(html).toContain(PUBLISHER);
    expect(html).not.toMatch(/<a\b/);
  });

  it("shows the app's version", async () => {
    const { container, unmount } = await mount(<AboutModal onClose={noop} />);
    await settle();
    expect(container.textContent).toContain("Journeyman version 1.2.3");
    await unmount();
  });

  it("keeps each text closed until asked, then shows it from inside the app", async () => {
    const { container, unmount } = await mount(<AboutModal onClose={noop} />);
    const toggle = button(container, /Read the privacy notice/);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(container.textContent).not.toContain("When the app goes online");
    await act(async () => toggle.click());
    await settle();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toBe("Hide the privacy notice");
    const region = container.querySelector("#about-privacy-text") as HTMLElement;
    expect(region.getAttribute("role")).toBe("region");
    expect(region.getAttribute("aria-label")).toBe("Text of the privacy notice");
    expect(region.tabIndex).toBe(0);
    expect(region.textContent).toContain("When the app goes online");
    expect(region.querySelector("table th[scope=col]")).not.toBeNull();
    await act(async () => toggle.click());
    expect(container.querySelector("#about-privacy-text")).toBeNull();
    await unmount();
  });

  it("shows the licence, the third-party notices and the AI notice in full", async () => {
    const { container, unmount } = await mount(<AboutModal onClose={noop} />);
    for (const name of [/licence/i, /third-party notices/i, /AI notice/i]) {
      await act(async () => button(container, new RegExp(`Read the ${name.source}`, "i")).click());
      await settle();
    }
    const text = (id: string) => (container.querySelector(`#about-${id}-text`) as HTMLElement).textContent ?? "";
    // The notices load lazily as a chunk of about 1 MB, which takes real time under a full parallel run, so wait for
    // the text rather than for a few ticks.
    await vi.waitFor(() => expect(text("third-party")).toContain("THIRD-PARTY NOTICES FOR JOURNEYMAN"), {
      timeout: 15_000,
    });
    expect(text("licence")).toContain("Apache License");
    expect(text("licence")).toContain("Version 2.0, January 2004");
    expect(text("third-party")).toContain("THIRD-PARTY NOTICES FOR JOURNEYMAN");
    expect(text("third-party").length).toBeGreaterThan(900_000);
    expect(text("ai")).toContain("What the mentor is");
    expect(text("ai")).toContain("The crisis protocol");
    await unmount();
  });

  it("closes on Escape and returns focus to what had it", async () => {
    const opener = document.createElement("button");
    document.body.appendChild(opener);
    opener.focus();
    const onClose = vi.fn();
    const { container, unmount } = await mount(<AboutModal onClose={onClose} />);
    expect(container.contains(document.activeElement)).toBe(true);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("has no accessibility violations with every text open", async () => {
    const { container, unmount } = await mount(<AboutModal onClose={noop} />);
    for (const d of DOCS) {
      await act(async () => button(container, new RegExp(`Read the ${d.title.toLowerCase()}`)).click());
      await settle();
    }
    await vi.waitFor(() => expect(container.textContent).not.toContain("Loading…"), { timeout: 15_000 });
    expect(await violations(container)).toEqual([]);
    await unmount();
  });
});

describe("what the dialog reads", () => {
  it("is the repository's Apache-2.0 LICENSE", () => {
    expect(licenseFile).not.toMatch(/TO BE (DRAFTED|SET)/);
    expect(licenseFile).toContain("Apache License");
    expect(licenseFile).not.toMatch(/Business Source/);
  });

  it("is the generated notices file, which the installer also carries", () => {
    expect(noticesFile.startsWith("THIRD-PARTY NOTICES FOR JOURNEYMAN")).toBe(true);
    expect(tauriConf).toContain("THIRD_PARTY_NOTICES.txt");
  });

  it("keeps the privacy and AI notices as the website words them: no pre-release line, no placeholder, no live link", async () => {
    const [privacy, ai] = await Promise.all(DOCS.filter((d) => ["privacy", "ai"].includes(d.id)).map((d) => d.body()));
    for (const t of [privacy.text, ai.text]) {
      expect(t).not.toMatch(/has not been released yet/);
      expect(t).not.toMatch(/TODO|TO BE |\[APP VERSION\]/);
    }
    expect(privacy.text).toContain("## What stays on your computer");
    expect(privacy.text).toContain("Crystal Warden Supply Chain Labs LLC, doing business as Crystal Warden Labs.");
    expect(ai.text).toContain("OLMo 3 7B Instruct");
  });
});
