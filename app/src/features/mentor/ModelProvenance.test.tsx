import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { ModelProvenance } from "./ModelProvenance";
import { MENTOR_MODELS } from "./modelInfo";
import { ModelDownloaderModal } from "../app/ModelDownloaderModal";
import { SettingsModal, type SettingsModalProps } from "../app/SettingsModal";

const gemma = MENTOR_MODELS.find((m) => m.name === "Gemma 4 31B")!;
const qwen = MENTOR_MODELS.find((m) => m.name.startsWith("Qwen3"))!;
const noop = () => {};
// React escapes quotes in text; the facts are compared as the page reads them.
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");

describe("the mentor model's provenance and terms", () => {
  it("names the model, its publisher, its license with where the publisher states it, and its source", () => {
    const html = text(renderToString(<ModelProvenance model={gemma} />));
    expect(html).toContain("Gemma 4 31B");
    expect(html).toContain("Google DeepMind");
    expect(html).toContain("Apache-2.0");
    expect(html).toContain("https://ai.google.dev/gemma/docs/gemma_4_license");
    expect(html).toContain("huggingface.co/google/gemma-4-31B-it-qat-q4_0-gguf");
    expect(html).toContain("Read the license");
    // Folded until asked for: the text is a click away, not a wall in the offer.
    expect(html).not.toContain("TERMS AND CONDITIONS");
  });

  it("says what the maker has published about the training data, with a link to its documentation", () => {
    const olmo = MENTOR_MODELS.find((m) => m.name === "OLMo 3 7B Instruct")!;
    const html = renderToString(<ModelProvenance model={olmo} />);
    expect(text(html)).toContain("Training data");
    expect(text(html)).toContain("Fully published");
    expect(html).toContain('href="https://huggingface.co/datasets/allenai/dolma3_mix-6T-1025-7B"');
    expect(text(renderToString(<ModelProvenance model={qwen} />))).toContain("Not published");
  });

  it("reads the license text in place when opened", () => {
    const html = renderToString(<ModelProvenance model={qwen} initiallyOpen />);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain("Hide the license");
    expect(text(html)).toContain("TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION");
    expect(text(html)).toContain("Alibaba Cloud");
  });

  it("is in the download offer, before anything downloads", () => {
    const offer = text(
      renderToString(
        <ModelDownloaderModal
          show
          downloadComplete={false}
          isDownloading={false}
          downloadProgress={null}
          downloadError={null}
          onDecline={noop}
          onStartDownload={noop}
        />,
      ),
    );
    expect(offer).toContain("Publisher");
    expect(offer).toContain("Read the license");
    expect(offer.indexOf("Read the license")).toBeLessThan(offer.indexOf("Download ("));
  });

  it("is in Settings: the model a download fetches when none serves, the serving one when the catalogue knows it", () => {
    const props: SettingsModalProps = {
      onClose: noop,
      theme: "dark",
      setTheme: noop,
      fontSize: "normal",
      setFontSize: noop,
      readingFont: "inter",
      setReadingFont: noop,
      codeFont: "jetbrains-mono",
      setCodeFont: noop,
      textWeight: "theme",
      setTextWeight: noop,
      reducedMotion: false,
      setReducedMotion: noop,
      storyMode: "full",
      setStoryMode: noop,
      servingModel: null,
      isRagMode: false,
      setIsRagMode: noop,
      onDownloadModel: noop,
      onDeleteData: noop,
    };
    const none = text(renderToString(<SettingsModal {...props} />));
    expect(none).toContain("The model a download fetches");
    expect(none).toContain("Read the license");
    expect(none.indexOf("Read the license")).toBeLessThan(none.indexOf("Download the mentor model"));

    const serving = text(renderToString(<SettingsModal {...props} servingModel="gemma-4-31B_q4_0-it" />));
    expect(serving).toContain("The model answering");
    expect(serving).toContain("Google DeepMind");

    // A file an earlier version fetched is named, never described as a model it may not be.
    const unknown = text(renderToString(<SettingsModal {...props} servingModel="model" />));
    expect(unknown).not.toContain("Publisher");

    const floor = text(renderToString(<SettingsModal {...props} mentorAvailable={false} />));
    expect(floor).not.toContain("Publisher");
  });
});
