// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act } from "react";
import { mount, violations } from "../../a11y/axeRender";
import { MentorTestView, type MentorTestViewProps } from "./MentorTestModal";
import {
  NOT_RECOMMENDED_WARNING,
  firstChoice,
  outcomeText,
  phaseText,
  progressText,
  verdictText,
  type TestEstimate,
} from "./mentorTest";
import { optionsActions } from "./helpActions";
import { menuPaletteCommands } from "../../menu/shortcuts";
import { ModelDownloaderModal } from "./ModelDownloaderModal";
import { MENTOR_MODELS } from "../mentor/modelInfo";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const GEMMA = "gemma-4-31B_q4_0-it.gguf";
const QWEN = "Qwen3-4B-Instruct-2507-Q4_K_M.gguf";

/** A floor laptop: 12 GB, 4 cores. Qwen fits but is not recommended; Gemma does not fit. */
const floorEstimate: TestEstimate = {
  device: {
    ram_gb: 12,
    ram_source: "host",
    vram_gb: 0,
    vram_source: "none",
    cpu_cores: 4,
    cpu_threads: 8,
    unified: false,
  } as TestEstimate["device"],
  estimated_tier: "floor",
  reason: "Floor tier",
  estimated_model: null,
  mentor_model: null,
  models: [
    {
      file: GEMMA,
      params_b: 31,
      approx_bytes: 17_651_001_568,
      downloaded: false,
      recommended: false,
      fits_in_memory: false,
    },
    {
      file: QWEN,
      params_b: 4,
      approx_bytes: 2_497_280_736,
      downloaded: true,
      recommended: false,
      fits_in_memory: true,
    },
  ],
  override: null,
  thresholds: { usable: 3, comfortable: 8 },
  limits: { seconds: 90, max_tokens: 96, context_tokens: 1024, threads: 3 },
  prompt: "In two sentences, what does that error mean?",
  running: false,
};

/** A mid desktop: Qwen recommended and downloaded, Gemma fits but is not recommended and not downloaded. */
const midEstimate: TestEstimate = {
  ...floorEstimate,
  device: { ...floorEstimate.device, ram_gb: 32, cpu_cores: 8, cpu_threads: 16 },
  estimated_tier: "mid",
  estimated_model: QWEN,
  mentor_model: QWEN,
  models: [
    {
      file: GEMMA,
      params_b: 31,
      approx_bytes: 17_651_001_568,
      downloaded: false,
      recommended: false,
      fits_in_memory: true,
    },
    { file: QWEN, params_b: 4, approx_bytes: 2_497_280_736, downloaded: true, recommended: true, fits_in_memory: true },
  ],
};

const noop = () => {};
const base: MentorTestViewProps = {
  estimate: midEstimate,
  selected: QWEN,
  onSelect: noop,
  run: { status: "idle" },
  chosen: null,
  error: null,
  onStart: noop,
  onCancel: noop,
  onDownload: noop,
  onUse: noop,
  onClose: noop,
};

const liveRegions = (c: HTMLElement) => [...c.querySelectorAll('[role="status"][aria-live="polite"], [role="alert"]')];

describe("the mentor test dialog", () => {
  it("is a modal dialog that takes focus and passes axe", async () => {
    const { container, unmount } = await mount(<MentorTestView {...base} />);
    const dialog = container.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("aria-labelledby")).toBe("mentor-test-title");
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("shows the estimate with the measured device and what it means", async () => {
    const { container, unmount } = await mount(<MentorTestView {...base} estimate={floorEstimate} />);
    const text = container.textContent ?? "";
    expect(text).toContain("12 GB of memory");
    expect(text).toContain("4 physical cores and 8 threads");
    expect(text).toContain("0 GB of graphics memory (no graphics card with its own memory was found)");
    expect(text).toContain("no local mentor (floor tier)");
    expect(text).toContain("17.7 GB download");
    expect(text).toContain("Apache-2.0");
    expect(text).toContain("too large for this computer's memory");
    expect(container.querySelector<HTMLInputElement>(`input[id*="gemma"]`)!.disabled).toBe(true);
    await unmount();
  });

  it("warns in plain words only when the estimate does not recommend the chosen model", async () => {
    const recommended = await mount(<MentorTestView {...base} selected={QWEN} />);
    expect(recommended.container.textContent).not.toContain(NOT_RECOMMENDED_WARNING);
    // The warning's region is there, empty, so the warning is announced when a choice brings it.
    expect(recommended.container.querySelector(".mentor-test-warning")!.getAttribute("aria-live")).toBe("polite");
    await recommended.rerender(<MentorTestView {...base} selected={GEMMA} />);
    expect(recommended.container.querySelector(".mentor-test-warning")!.textContent).toContain(NOT_RECOMMENDED_WARNING);
    await recommended.unmount();

    const floor = await mount(<MentorTestView {...base} estimate={floorEstimate} selected={QWEN} />);
    expect(floor.container.textContent).toContain(NOT_RECOMMENDED_WARNING);
    await floor.unmount();
  });

  it("offers a model not downloaded through the downloader, never a test of it", async () => {
    const onDownload = vi.fn();
    const { container, unmount } = await mount(<MentorTestView {...base} selected={GEMMA} onDownload={onDownload} />);
    const buttons = [...container.querySelectorAll("button")].map((b) => b.textContent);
    expect(buttons).toContain("Download Gemma 4 31B (17.7 GB)…");
    expect(buttons).not.toContain("Start the test");
    [...container.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Download"))!.click();
    expect(onDownload).toHaveBeenCalledWith(GEMMA);
    await unmount();
  });

  it("puts every message in a live region and offers only Cancel while a test runs", async () => {
    const onCancel = vi.fn();
    const { container, rerender, unmount } = await mount(
      <MentorTestView
        {...base}
        run={{ status: "running", phase: "answering", elapsedMs: 12_000, tokens: 17 }}
        onCancel={onCancel}
      />,
    );
    const status = container.querySelector(".mentor-test-status")!;
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).toBe("The model is answering…");
    expect(container.textContent).toContain("17 tokens so far");
    const buttons = [...container.querySelectorAll(".dl-actions button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["Cancel the test"]);
    (buttons[0] as HTMLButtonElement).click();
    expect(onCancel).toHaveBeenCalled();
    expect(container.querySelector("fieldset")!.disabled).toBe(true);

    await rerender(<MentorTestView {...base} error="A test is already running." />);
    expect(container.querySelector('[role="alert"]')!.textContent).toContain("A test is already running.");
    expect(liveRegions(container).length).toBe(3);
    await unmount();
  });

  it("shows the result, the answer and the verdict, and offers the model as the mentor only when usable", async () => {
    const finished = (tps: number, verdict: "too_slow" | "usable" | "comfortable") => ({
      status: "done" as const,
      modelFile: GEMMA,
      mentorResumed: true,
      outcome: {
        kind: "finished" as const,
        load_ms: 21_400,
        first_token_ms: 3_100,
        tokens: 96,
        tokens_per_second: tps,
        verdict,
        answer: "A KeyError means the key is not in the dictionary.",
        capped: true,
      },
    });
    const onUse = vi.fn();
    const usable = await mount(
      <MentorTestView
        {...base}
        estimate={{ ...midEstimate, models: midEstimate.models.map((m) => ({ ...m, downloaded: true })) }}
        selected={GEMMA}
        run={finished(4.2, "usable")}
        onUse={onUse}
      />,
    );
    const text = usable.container.textContent ?? "";
    expect(text).toContain("21.4 s");
    expect(text).toContain("3.1 s");
    expect(text).toContain("4.2 tokens a second");
    expect(text).toContain("A KeyError means the key is not in the dictionary.");
    expect(usable.container.querySelector(".mentor-test-status")!.textContent).toContain("Usable but slow");
    expect(usable.container.querySelector(".mentor-test-status")!.textContent).toContain(
      "The mentor has started again.",
    );
    const use = [...usable.container.querySelectorAll("button")].find(
      (b) => b.textContent === "Use this model as my mentor",
    );
    expect(use).toBeTruthy();
    use!.click();
    expect(onUse).toHaveBeenCalledWith(GEMMA);
    await usable.rerender(<MentorTestView {...base} selected={GEMMA} run={finished(4.2, "usable")} chosen={GEMMA} />);
    expect(usable.container.querySelector(".mentor-test-status")!.textContent).toContain(
      "Gemma 4 31B is your mentor now",
    );
    expect([...usable.container.querySelectorAll("button")].map((b) => b.textContent)).not.toContain(
      "Use this model as my mentor",
    );
    await usable.unmount();

    const slow = await mount(<MentorTestView {...base} selected={GEMMA} run={finished(1.4, "too_slow")} />);
    expect([...slow.container.querySelectorAll("button")].map((b) => b.textContent)).not.toContain(
      "Use this model as my mentor",
    );
    expect(slow.container.querySelector(".mentor-test-status")!.textContent).toContain("Too slow");
    await slow.unmount();
  });

  it("marks the answer as a mentor answer is: badge, AI attributes and a marked copy", async () => {
    const answer = "A KeyError means the key is not in the dictionary.";
    const signed = {
      generator: "Journeyman mentor",
      digitalSourceType: "http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia",
      model: "Qwen3-4B-Instruct-2507-Q4_K_M",
      created: "2026-11-25T10:00:00Z",
      sha256: "ab12",
      key: "cd34",
      sig: "ef56",
    };
    const run = (provenance?: typeof signed) => ({
      status: "done" as const,
      modelFile: QWEN,
      mentorResumed: false,
      provenance,
      outcome: {
        kind: "finished" as const,
        load_ms: 1,
        first_token_ms: 1,
        tokens: 12,
        tokens_per_second: 20,
        verdict: "comfortable" as const,
        answer,
        capped: false,
      },
    });
    const { container, rerender, unmount } = await mount(<MentorTestView {...base} run={run(signed)} />);
    const el = () => container.querySelector<HTMLElement>(".mentor-test-answer-message")!;
    expect(el().querySelector(".badge-ai")?.textContent).toBe("AI-generated");
    expect(el().getAttribute("data-ai-generated")).toBe("true");
    expect(el().getAttribute("data-ai-generator")).toBe("Journeyman mentor");
    expect(el().getAttribute("data-ai-digital-source-type")).toContain("trainedAlgorithmicMedia");
    expect(el().getAttribute("data-ai-sha256")).toBe("ab12");
    expect(el().getAttribute("data-ai-key")).toBe("cd34");
    expect(el().getAttribute("data-ai-signature")).toBe("ef56");

    const copy = async () => {
      const data: Record<string, string> = {};
      window.getSelection = (() => ({ toString: () => answer })) as never;
      const event = new Event("copy", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "clipboardData", { value: { setData: (t: string, v: string) => (data[t] = v) } });
      await act(async () => {
        el().querySelector("blockquote")!.dispatchEvent(event);
      });
      return data;
    };
    const data = await copy();
    expect(data["text/plain"]).toBe(answer);
    expect(data["text/html"]).toContain('data-ai-sha256="ab12"');
    const json = JSON.parse(data["text/html"].match(/<script type="application\/ld\+json">(.*)<\/script>/)![1]);
    expect(json.tool).toBe("Qwen3-4B-Instruct-2507-Q4_K_M");
    expect(json.isPartOfWholeAnswer).toBe(false);
    expect(json.provenance).toEqual({ sha256: "ab12", key: "cd34", signature: "ef56" });

    // Signing failed: the answer is still marked, flagged unsigned (G9).
    await rerender(<MentorTestView {...base} run={run(undefined)} />);
    expect(el().querySelector(".badge-ai")?.textContent).toBe("AI-generated");
    expect(el().getAttribute("data-ai-generated")).toBe("true");
    expect(el().getAttribute("data-ai-signature")).toBe("missing");
    expect(el().hasAttribute("data-ai-sha256")).toBe(false);
    const unsigned = await copy();
    expect(unsigned["text/html"]).toContain('data-ai-signature="missing"');
    expect(unsigned["text/plain"]).toBe(answer);
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("does not offer the model the mentor already uses", async () => {
    const run = {
      status: "done" as const,
      modelFile: QWEN,
      mentorResumed: false,
      outcome: {
        kind: "finished" as const,
        load_ms: 1,
        first_token_ms: 1,
        tokens: 9,
        tokens_per_second: 20,
        verdict: "comfortable" as const,
        answer: "x",
        capped: false,
      },
    };
    const { container, unmount } = await mount(<MentorTestView {...base} selected={QWEN} run={run} />);
    expect([...container.querySelectorAll("button")].map((b) => b.textContent)).not.toContain(
      "Use this model as my mentor",
    );
    await unmount();
  });
});

describe("the mentor test's words", () => {
  const t = { usable: 3, comfortable: 8 };
  it("says the verdict against the thresholds", () => {
    expect(verdictText("too_slow", 1.2, t)).toMatch(/^Too slow/);
    expect(verdictText("usable", 5, t)).toContain("between 3 and 8");
    expect(verdictText("comfortable", 20, t)).toContain("above 8");
  });
  it("says each way a test ends", () => {
    expect(outcomeText({ kind: "cancelled" }, t, 90)).toContain("memory is free");
    expect(outcomeText({ kind: "timed_out", phase: "loading", tokens: 0 }, t, 90)).toContain(
      "did not finish loading within 90 seconds",
    );
    expect(outcomeText({ kind: "timed_out", phase: "answering", tokens: 40 }, t, 90)).toContain("40 tokens");
    expect(outcomeText({ kind: "failed", message: "boom" }, t, 90)).toContain("boom");
  });
  it("shows progress honestly", () => {
    expect(phaseText({ status: "running", phase: "pausing", elapsedMs: 0, tokens: 0 })).toContain("Pausing the mentor");
    expect(progressText({ status: "running", phase: "loading", elapsedMs: 4_200, tokens: 0 })).toBe(
      "Loading the model… 4.2 s so far.",
    );
    expect(progressText({ status: "running", phase: "answering", elapsedMs: 9_000, tokens: 1 })).toContain(
      "1 token so far",
    );
    expect(progressText({ status: "idle" })).toBe("");
  });
  it("selects the estimate's model first, else the smallest that fits", () => {
    expect(firstChoice(midEstimate)).toBe(QWEN);
    expect(firstChoice(floorEstimate)).toBe(QWEN);
  });
});

describe("the downloader, fetching a model to test", () => {
  it("names the model under test with its size, and does not say the mentor is starting", async () => {
    const gemma = MENTOR_MODELS.find((m) => m.file === GEMMA)!;
    const offer = await mount(
      <ModelDownloaderModal
        show
        downloadComplete={false}
        isDownloading={false}
        downloadProgress={null}
        downloadError={null}
        onDecline={noop}
        onStartDownload={noop}
        testModel={gemma}
      />,
    );
    expect(offer.container.textContent).toContain("Download Gemma 4 31B to test it?");
    expect(offer.container.textContent).toContain("Download (17.7 GB)");
    await offer.rerender(
      <ModelDownloaderModal
        show
        downloadComplete
        isDownloading={false}
        downloadProgress={null}
        downloadError={null}
        onDecline={noop}
        onStartDownload={noop}
        testModel={gemma}
      />,
    );
    expect(offer.container.textContent).toContain("go back to the test");
    expect(offer.container.textContent).not.toContain("the mentor is starting");
    await offer.unmount();
  });
});

describe("the menu item", () => {
  it("sits in the Options menu and the palette, and is left out of an edition without a mentor", () => {
    expect(optionsActions({}, false).map((a) => a.id)).toContain("app.testMentor");
    expect(optionsActions({ "app.testMentor": false }, false).map((a) => a.id)).not.toContain("app.testMentor");
    const handlers = { "app.testMentor": noop };
    expect(menuPaletteCommands(handlers, "other", { enabled: {} }).map((c) => c.title)).toContain(
      "Test This Computer for the Mentor",
    );
    expect(menuPaletteCommands(handlers, "other", { enabled: { "app.testMentor": false } })).toEqual([]);
  });
});
