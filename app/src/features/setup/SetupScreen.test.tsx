// @vitest-environment jsdom
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mount, violations } from "../../a11y/axeRender";
import { applyPreferenceClasses } from "../../a11y/prefClasses";
import { DEFAULT_DISPLAY_PREFS } from "../app/displayPrefs";
import type { FontSize, Theme } from "../../types";
import type { MentorStatus } from "../mentor/mentorStatus";
import { SetupScreen, type SetupMentor, type SetupScreenProps } from "./SetupScreen";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const MODEL = { name: "Qwen3-4B", size: "2.5 GB" };

/** The setup as App wires it: the choices land on the page the way the preferences hook applies them. */
function Harness(props: Partial<SetupScreenProps> & { mentor?: SetupMentor; onFinish?: (start: boolean) => void }) {
  const [theme, setThemeState] = useState<Theme>("dark");
  const [fontSize, setFontSizeState] = useState<FontSize>("normal");
  const setTheme = (t: Theme) => {
    setThemeState(t);
    applyPreferenceClasses(
      { ...DEFAULT_DISPLAY_PREFS, theme: t, fontSize },
      document.documentElement,
      document.body,
      true,
    );
  };
  const setFontSize = (s: FontSize) => {
    setFontSizeState(s);
    applyPreferenceClasses(
      { ...DEFAULT_DISPLAY_PREFS, theme, fontSize: s },
      document.documentElement,
      document.body,
      true,
    );
  };
  return (
    <SetupScreen
      theme={theme}
      setTheme={setTheme}
      fontSize={fontSize}
      setFontSize={setFontSize}
      mentor="available"
      model={MODEL}
      status={null}
      isDownloading={false}
      downloadPercent={null}
      downloadComplete={false}
      downloadError={null}
      onDownload={() => {}}
      onFinish={() => {}}
      {...props}
    />
  );
}

const q = <T extends Element>(c: HTMLElement, sel: string) => c.querySelector<T>(sel);
const button = (c: HTMLElement, name: string) =>
  [...c.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(name)) as
    HTMLButtonElement | undefined;
const click = (el: Element | undefined | null) =>
  act(async () => {
    (el as HTMLElement).click();
  });
const title = (c: HTMLElement) => q(c, "#setup-title")?.textContent ?? "";

afterEach(() => {
  document.body.innerHTML = "";
  document.documentElement.className = "";
});

describe("the first-run setup", () => {
  it("is a labelled modal dialog, with focus on the first step's heading", async () => {
    const { container, unmount } = await mount(<Harness />);
    const dialog = q(container, '[role="dialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-labelledby")).toBe("setup-title");
    expect(title(container)).toContain("Make it yours");
    expect(title(container)).toContain("Step 1 of 3");
    expect(document.activeElement).toBe(q(container, "#setup-title"));
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("walks the three steps with Continue and Back, moving focus to each step's heading", async () => {
    const { container, unmount } = await mount(<Harness />);
    await click(button(container, "Continue"));
    expect(title(container)).toContain("Your mentor");
    expect(title(container)).toContain("Step 2 of 3");
    expect(document.activeElement).toBe(q(container, "#setup-title"));
    await click(button(container, "Continue"));
    expect(title(container)).toContain("Ready");
    expect(document.activeElement).toBe(q(container, "#setup-title"));
    expect(button(container, "Start the first lesson")).toBeTruthy();
    await click(button(container, "Back"));
    expect(title(container)).toContain("Your mentor");
    await unmount();
  });

  it("lets every step but the last be skipped, and skipping leaves the choices as they were", async () => {
    const { container, unmount } = await mount(<Harness />);
    await click(button(container, "Skip this step"));
    expect(title(container)).toContain("Your mentor");
    expect(q(container, "#setup-theme-dark")).toBeNull();
    await click(button(container, "Skip this step"));
    expect(title(container)).toContain("Ready");
    expect(button(container, "Skip this step")).toBeUndefined();
    expect(container.textContent).toContain("The theme is Dark.");
    await unmount();
  });

  it("applies a theme and a text size at once, so the setup itself restyles", async () => {
    const { container, unmount } = await mount(<Harness />);
    await click(q(container, "#setup-theme-light"));
    expect(document.documentElement.classList.contains("light-mode")).toBe(true);
    expect(q<HTMLInputElement>(container, "#setup-theme-light")!.checked).toBe(true);
    await click(q(container, "#setup-theme-nishiki"));
    expect(document.documentElement.classList.contains("nishiki-mode")).toBe(true);
    expect(document.documentElement.classList.contains("light-mode")).toBe(false);
    await click(q(container, "#setup-size-larger"));
    expect(document.body.classList.contains("font-scale-larger")).toBe(true);
    await unmount();
  });

  it("offers every theme as a tile with a colour preview, as radios in one group", async () => {
    const { container, unmount } = await mount(<Harness />);
    const radios = [...container.querySelectorAll<HTMLInputElement>('input[name="setup-theme"]')];
    expect(radios.map((r) => r.id.replace("setup-theme-", ""))).toEqual([
      "system",
      "light",
      "dark",
      "high-contrast",
      "basalt",
      "aurora",
      "nightshade",
      "pastel-prism",
      "tessera",
      "nishiki",
    ]);
    expect(container.querySelectorAll(".setup-swatch").length).toBe(10);
    // The preview is decoration: each tile is named by its text.
    for (const s of container.querySelectorAll(".setup-swatch")) expect(s.getAttribute("aria-hidden")).toBe("true");
    expect(container.querySelector('label[for="setup-theme-high-contrast"]')?.textContent).toContain("High Contrast");
    await unmount();
  });

  it("says what this computer can run and offers the download only when asked, never starting it by itself", async () => {
    const onDownload = vi.fn();
    const { container, unmount } = await mount(<Harness onDownload={onDownload} />);
    await click(button(container, "Continue"));
    const offer = q(container, '[data-qa="setup-mentor-offer"]')!.textContent!;
    expect(offer).toContain("Your computer can run a local mentor (Qwen3-4B, 2.5 GB). Download it now?");
    expect(onDownload).not.toHaveBeenCalled();
    await click(button(container, "Download"));
    expect(onDownload).toHaveBeenCalledTimes(1);
    await unmount();
  });

  it("moves on from the offer with Not now, without downloading", async () => {
    const onDownload = vi.fn();
    const { container, unmount } = await mount(<Harness onDownload={onDownload} />);
    await click(button(container, "Continue"));
    await click(button(container, "Not now"));
    expect(title(container)).toContain("Ready");
    expect(container.textContent).toContain("not downloaded");
    expect(onDownload).not.toHaveBeenCalled();
    await unmount();
  });

  it("shows the download's progress and lets the learner go on while it runs", async () => {
    const { container, unmount } = await mount(<Harness isDownloading downloadPercent={42} />);
    await click(button(container, "Continue"));
    const bar = q(container, '[role="progressbar"]')!;
    expect(bar.getAttribute("aria-valuenow")).toBe("42");
    expect(container.textContent).toContain("You can carry on while it downloads");
    expect(button(container, "Download")).toBeUndefined();
    await click(button(container, "Continue"));
    expect(container.textContent).toContain("downloading, 42% so far");
    await unmount();
  });

  it("does not offer a model that is already on the computer", async () => {
    const status: MentorStatus = {
      state: "stopped",
      reason: "server_missing",
      model: "Qwen3-4B",
      server_path: "C:\\a\\llama-server.exe",
    };
    const { container, unmount } = await mount(<Harness status={status} />);
    await click(button(container, "Continue"));
    expect(q(container, '[data-qa="setup-mentor-offer"]')).toBeNull();
    expect(q(container, '[data-qa="setup-mentor-have"]')!.textContent).toContain("already on this computer");
    expect(button(container, "Download")).toBeUndefined();
    await unmount();
  });

  it("says so plainly on a device that cannot run a model, and moves on", async () => {
    const { container, unmount } = await mount(<Harness mentor="device-none" />);
    await click(button(container, "Continue"));
    expect(title(container)).toContain("Your mentor");
    expect(container.textContent).toContain("This computer is not set up to run a local mentor");
    expect(button(container, "Download")).toBeUndefined();
    await click(button(container, "Continue"));
    expect(container.textContent).toContain("No local mentor on this computer.");
    await unmount();
  });

  it("leaves the mentor step out of an edition that has no mentor", async () => {
    const { container, unmount } = await mount(<Harness mentor="edition-none" />);
    expect(title(container)).toContain("Step 1 of 2");
    await click(button(container, "Continue"));
    expect(title(container)).toContain("Ready");
    expect(title(container)).toContain("Step 2 of 2");
    expect(container.textContent).toContain("This edition has no mentor.");
    expect(container.textContent).not.toContain("Download");
    await unmount();
  });

  it("for a pack with no lessons offers no first lesson and does not mention lessons", async () => {
    const onFinish = vi.fn();
    const { container, unmount } = await mount(<Harness hasLessons={false} mentor="device-none" onFinish={onFinish} />);
    await click(button(container, "Continue"));
    expect(container.textContent).not.toMatch(/lesson/i);
    expect(container.textContent).toContain("The reading and the Stuck? panel work");
    await click(button(container, "Continue"));
    expect(button(container, "Start the first lesson")).toBeUndefined();
    await click(button(container, "Finish"));
    expect(onFinish).toHaveBeenCalledWith(false);
    await unmount();
  });

  it("with the mentor off offers no download until the reader turns it on", async () => {
    const turnedOn = vi.fn();
    const { container, unmount } = await mount(<Harness mentorOn={false} onTurnOnMentor={turnedOn} />);
    await click(button(container, "Continue"));
    expect(q(container, '[data-qa="setup-mentor-off"]')).not.toBeNull();
    expect(q(container, '[data-qa="setup-mentor-offer"]')).toBeNull();
    expect(button(container, "Download")).toBeUndefined();
    await click(button(container, "Turn the mentor on"));
    expect(turnedOn).toHaveBeenCalled();
    await click(button(container, "Continue"));
    expect(container.textContent).toContain("The mentor is off. You can turn it on in Settings.");
    await unmount();
  });

  it("finishes with Start the first lesson, or Finish, or Escape, saying which", async () => {
    const onFinish = vi.fn();
    const { container, unmount } = await mount(<Harness mentor="edition-none" onFinish={onFinish} />);
    await click(button(container, "Continue"));
    await click(button(container, "Start the first lesson"));
    expect(onFinish).toHaveBeenLastCalledWith(true);
    await click(button(container, "Finish"));
    expect(onFinish).toHaveBeenLastCalledWith(false);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onFinish).toHaveBeenCalledTimes(3);
    expect(onFinish).toHaveBeenLastCalledWith(false);
    await unmount();
  });

  it("shows a failed download in an alert and keeps the offer", async () => {
    const { container, unmount } = await mount(<Harness downloadError="connection reset" />);
    await click(button(container, "Continue"));
    expect(q(container, '[role="alert"]')!.textContent).toContain("connection reset");
    expect(button(container, "Download")).toBeTruthy();
    await unmount();
  });
});
