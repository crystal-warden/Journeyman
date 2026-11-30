// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount, violations } from "../../a11y/axeRender";
import { MentorModelChoice, MentorModelChoiceView } from "./MentorModelChoice";
import type { ModelChoices } from "./modelChoices";

// The desktop app is "behind" this page for the connected picker; the flag is read when the module loads.
vi.hoisted(() => {
  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {};
});
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const GEMMA = "gemma-4-31B_q4_0-it.gguf";
const OLMO = "Olmo-3-7B-Instruct-Q4_K_M.gguf";
const QWEN = "Qwen3-4B-Instruct-2507-Q4_K_M.gguf";

/** A computer with a 12 GB card: OLMo is offered beside the recommended Qwen, which is chosen. */
const card12: ModelChoices = {
  tier: "full",
  offered: [OLMO, QWEN],
  recommended: QWEN,
  selected: QWEN,
  downloaded: [QWEN],
};
/** A computer with a 24 GB card: all three, Gemma recommended. */
const card24: ModelChoices = {
  tier: "full",
  offered: [GEMMA, OLMO, QWEN],
  recommended: GEMMA,
  selected: GEMMA,
  downloaded: [],
};
const mid: ModelChoices = { tier: "mid", offered: [QWEN], recommended: QWEN, selected: QWEN, downloaded: [] };
const floor: ModelChoices = { tier: "floor", offered: [], recommended: null, selected: null, downloaded: [] };

const noop = () => {};
const radios = (c: HTMLElement) => [...c.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
const labelOf = (c: HTMLElement, r: HTMLInputElement) => c.querySelector(`label[for="${r.id}"]`)?.textContent ?? "";

describe("the mentor model picker", () => {
  it("lists the offered models, largest first, with the recommended one chosen and marked", async () => {
    const { container, unmount } = await mount(<MentorModelChoiceView choices={card24} onChoose={noop} />);
    const boxes = radios(container);
    expect(boxes.map((r) => labelOf(container, r).replace(/ \(recommended.*\)/, ""))).toEqual([
      "Gemma 4 31B",
      "OLMo 3 7B Instruct",
      "Qwen3-4B-Instruct-2507",
    ]);
    expect(boxes.map((r) => r.checked)).toEqual([true, false, false]);
    expect(labelOf(container, boxes[0])).toContain("recommended for this computer");
    expect(labelOf(container, boxes[1])).not.toContain("recommended");
    expect(boxes.every((r) => r.name === boxes[0].name)).toBe(true);
    await unmount();
  });

  it("says for each model its maker, license, size, what is known of its training data, and links the maker's documentation", async () => {
    const { container, unmount } = await mount(<MentorModelChoiceView choices={card12} onChoose={noop} />);
    const text = container.textContent ?? "";
    expect(text).toContain("the Allen Institute for AI (Ai2)");
    expect(text).toContain("the Qwen team at Alibaba Cloud");
    expect(text).toContain("Apache-2.0");
    expect(text).toContain("4.5 GB");
    expect(text).toContain("Fully published");
    expect(text).toContain("Not published");
    const links = [...container.querySelectorAll("a")].map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links).toEqual([
      ["OLMo's datasets", "https://huggingface.co/datasets/allenai/dolma3_mix-6T-1025-7B"],
      ["Qwen's model card", "https://huggingface.co/Qwen/Qwen3-4B-Instruct-2507"],
    ]);
    // Every link says where it goes and that it leaves the app, and its address is written out for reading offline.
    for (const a of container.querySelectorAll("a"))
      expect(a.getAttribute("aria-label")).toContain("opens in your web browser");
    expect(text).toContain("huggingface.co/datasets/allenai/dolma3_mix-6T-1025-7B");
    // Each radio is described by its facts.
    for (const r of radios(container)) {
      const facts = container.querySelector(`#${r.getAttribute("aria-describedby")}`);
      expect(facts?.textContent).toMatch(/Made by .* License Apache-2\.0/);
    }
    await unmount();
  });

  it("chooses another offered model when it is picked, and not the one already chosen", async () => {
    const onChoose = vi.fn();
    const { container, unmount } = await mount(<MentorModelChoiceView choices={card12} onChoose={onChoose} />);
    const [olmo] = radios(container);
    await act(async () => olmo.click());
    expect(onChoose).toHaveBeenCalledWith(OLMO);
    expect(onChoose).toHaveBeenCalledTimes(1);
    // The chosen model stays checked until the app answers with the new choice.
    expect(radios(container)[1].checked).toBe(true);
    await unmount();
  });

  it("ignores a pick while a choice is being saved", async () => {
    const onChoose = vi.fn();
    const { container, unmount } = await mount(<MentorModelChoiceView choices={card12} onChoose={onChoose} pending />);
    await act(async () => radios(container)[0].click());
    expect(onChoose).not.toHaveBeenCalled();
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Saving your choice");
    await unmount();
  });

  it("offers the download of a chosen model that is not on this computer yet, and announces the choice", async () => {
    const onDownload = vi.fn();
    const chosen: ModelChoices = { ...card12, selected: OLMO };
    const { container, unmount } = await mount(
      <MentorModelChoiceView choices={chosen} onChoose={noop} onDownload={onDownload} />,
    );
    const status = container.querySelector('[role="status"][aria-live="polite"]')!;
    expect(status.textContent).toContain("OLMo 3 7B Instruct is the mentor's model");
    expect(status.textContent).toContain("not on this computer yet");
    const button = [...container.querySelectorAll("button")].find((b) =>
      b.textContent?.startsWith("Download OLMo 3 7B Instruct"),
    )!;
    expect(button.textContent).toContain("4.5 GB");
    await act(async () => button.click());
    expect(onDownload).toHaveBeenCalledTimes(1);
    // A model already on disk has nothing to download.
    await unmount();
    const ready = await mount(<MentorModelChoiceView choices={card12} onChoose={noop} onDownload={onDownload} />);
    expect([...ready.container.querySelectorAll("button")]).toHaveLength(0);
    await ready.unmount();
  });

  it("names the one model offered on a computer that has no other, and shows nothing where no model runs", async () => {
    const one = await mount(<MentorModelChoiceView choices={mid} onChoose={noop} />);
    expect(radios(one.container)).toHaveLength(1);
    expect(radios(one.container)[0].checked).toBe(true);
    expect(one.container.textContent).toContain("Only this model is offered on this computer");
    await one.unmount();
    for (const choices of [floor, null]) {
      const none = await mount(<MentorModelChoiceView choices={choices} onChoose={noop} />);
      expect(none.container.innerHTML).toBe("");
      await none.unmount();
    }
  });

  it("opens the documentation in the web browser through the app, never as a page of the app's window", async () => {
    invoke.mockReset();
    invoke.mockResolvedValue(undefined);
    const { container, unmount } = await mount(<MentorModelChoiceView choices={card12} onChoose={noop} />);
    const link = container.querySelector("a")!;
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => void link.dispatchEvent(click));
    expect(click.defaultPrevented).toBe(true);
    expect(invoke).toHaveBeenCalledWith("open_model_docs", { modelFile: OLMO });
    await unmount();
  });

  it("passes axe and is reachable by keyboard and screen reader: one labelled group of labelled radios, live regions mounted", async () => {
    for (const choices of [card24, card12, mid, { ...card12, selected: OLMO }]) {
      const { container, unmount } = await mount(
        <MentorModelChoiceView
          choices={choices}
          onChoose={noop}
          onDownload={noop}
          error="That model could not be chosen."
        />,
      );
      expect(await violations(container)).toEqual([]);
      const group = container.querySelector("fieldset")!;
      expect(group.querySelector("legend")?.textContent).toBe("Mentor model");
      expect(group.getAttribute("aria-describedby")).toBeTruthy();
      for (const r of radios(container)) {
        expect(container.querySelector(`label[for="${r.id}"]`)).not.toBeNull();
        expect(r.disabled).toBe(false);
        expect(r.tabIndex).toBeGreaterThanOrEqual(0);
      }
      expect(container.querySelector('[role="status"][aria-live="polite"]')).not.toBeNull();
      expect(container.querySelector('[role="alert"]')?.textContent).toContain("could not be chosen");
      await unmount();
    }
  });
});

describe("the picker connected to the app", () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it("reads the offered models and chooses another through the app, then reads them again", async () => {
    let choices: ModelChoices = card12;
    invoke.mockImplementation(async (cmd: string, args?: { modelFile?: string }) => {
      if (cmd === "mentor_model_choices") return choices;
      if (cmd === "choose_mentor_model") {
        choices = { ...choices, selected: args!.modelFile! };
        return undefined;
      }
      if (cmd === "mentor_model_file") return choices.selected;
      return null;
    });
    const { container, unmount } = await mount(<MentorModelChoice />);
    expect(invoke).toHaveBeenCalledWith("mentor_model_choices");
    expect(radios(container).map((r) => r.checked)).toEqual([false, true]);
    await act(async () => radios(container)[0].click());
    expect(invoke).toHaveBeenCalledWith("choose_mentor_model", { modelFile: OLMO });
    expect(radios(container).map((r) => r.checked)).toEqual([true, false]);
    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      "OLMo 3 7B Instruct is the mentor's model",
    );
    await unmount();
  });

  it("says why when the app refuses the choice, and keeps the model that was chosen", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "mentor_model_choices") return card12;
      if (cmd === "choose_mentor_model")
        throw "Olmo-3-7B-Instruct-Q4_K_M.gguf is not a mentor model offered on this computer.";
      return null;
    });
    const { container, unmount } = await mount(<MentorModelChoice />);
    await act(async () => radios(container)[0].click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "not a mentor model offered on this computer",
    );
    expect(radios(container).map((r) => r.checked)).toEqual([false, true]);
    await unmount();
  });
});
