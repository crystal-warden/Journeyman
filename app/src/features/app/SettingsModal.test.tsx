import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { SettingsModal, type SettingsModalProps } from "./SettingsModal";

const noop = () => {};
const props: SettingsModalProps = {
  onClose: noop,
  theme: "dark",
  setTheme: noop,
  fontSize: "normal",
  setFontSize: noop,
  readingFont: "opendyslexic",
  setReadingFont: noop,
  codeFont: "atkinson-mono",
  setCodeFont: noop,
  textWeight: "theme",
  setTextWeight: noop,
  reducedMotion: false,
  setReducedMotion: noop,
  storyMode: "brief",
  setStoryMode: noop,
  servingModel: null,
  isRagMode: false,
  setIsRagMode: noop,
  onDownloadModel: noop,
  onDeleteData: noop,
};

describe("the Settings dialog", () => {
  const html = renderToString(<SettingsModal {...props} />);

  it("is a labelled modal dialog", () => {
    expect(html).toMatch(/role="dialog"/);
    expect(html).toMatch(/aria-modal="true"/);
    expect(html).toMatch(/aria-labelledby="settings-title"/);
    expect(html).toMatch(/id="settings-title"/);
  });

  it("reads Display, then Mentor, then Data, with Delete My Data last", () => {
    const at = (text: string) => html.indexOf(text);
    expect(at(">Display<")).toBeGreaterThan(0);
    expect(at(">Display<")).toBeLessThan(at(">Mentor<"));
    expect(at(">Mentor<")).toBeLessThan(at(">Data<"));
    expect(at("Delete My Data")).toBeGreaterThan(at("Restore from a backup"));
    // Nothing follows the danger button: it is the last control in the dialog.
    expect(html.slice(html.indexOf("btn-danger"))).not.toMatch(/type="(button|checkbox|radio|file)"/);
  });

  it("shows the current preferences", () => {
    expect(html).toMatch(/id="settings-theme-dark"[^>]*checked/);
    expect(html).toMatch(/id="settings-reading-font-opendyslexic"[^>]*checked/);
    expect(html).toMatch(/id="settings-code-font-atkinson-mono"[^>]*checked/);
    expect(html).not.toMatch(/id="settings-motion"[^>]*checked/);
    expect(html).toMatch(/id="settings-story-brief"[^>]*checked/);
  });

  it("offers the reading fonts and the code fonts as two groups of radio buttons", () => {
    for (const v of ["inter", "atkinson", "lexend", "opendyslexic", "source-serif"])
      expect(html).toContain(`id="settings-reading-font-${v}"`);
    for (const v of ["jetbrains-mono", "atkinson-mono", "ibm-plex-mono", "cascadia-mono", "source-code-pro"])
      expect(html).toContain(`id="settings-code-font-${v}"`);
    expect(html).toContain(">Reading font<");
    expect(html).toContain(">Code font<");
    expect(html).not.toContain("settings-dyslexia");
  });

  it("labels every control it renders", () => {
    const ids = [...html.matchAll(/<input[^>]*id="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThanOrEqual(8);
    for (const id of ids) expect(html, id).toContain(`for="${id}"`);
  });

  it("offers the model download only when no model is serving", () => {
    expect(html).toContain("Download the mentor model");
    const serving = renderToString(<SettingsModal {...props} servingModel="Qwen3-4B" />);
    expect(serving).not.toContain("Download the mentor model");
    expect(serving).toContain("Qwen3-4B");
  });

  it("on the floor device tier, offers no mentor setting and no download, and says why", () => {
    const floor = renderToString(<SettingsModal {...props} mentorAvailable={false} />);
    expect(floor).not.toContain("Download the mentor model");
    expect(floor).not.toContain('id="settings-rag"');
    expect(floor).toContain("runs no local mentor model");
  });

  it("shows the learner's own choice of mentor model with a way to undo it, and nothing without one", () => {
    expect(html).not.toContain("Undo my choice");
    const chosen = renderToString(
      <SettingsModal
        {...props}
        servingModel="gemma-4-31B_q4_0-it"
        mentorOverride={{ name: "Gemma 4 31B", tokensPerSecond: 4.2 }}
      />,
    ).replace(/<!-- -->/g, "");
    expect(chosen).toContain("You chose Gemma 4 31B as your mentor after testing this computer");
    expect(chosen).toContain("4.2 tokens a second");
    expect(chosen).toContain("Undo my choice and go back to the estimate");
    // The undo is there on the floor tier too, where the estimate alone runs no model.
    const floor = renderToString(
      <SettingsModal
        {...props}
        mentorAvailable={false}
        mentorOverride={{ name: "Qwen3-4B-Instruct-2507", tokensPerSecond: 3.5 }}
      />,
    );
    expect(floor).toContain("Undo my choice");
  });
});
