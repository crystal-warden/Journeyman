import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { SettingsModal, type SettingsModalProps } from "../app/SettingsModal";
import { MentorPanel } from "./MentorPanel";
import appSrc from "../../App.tsx?raw";
import hookSrc from "./useMentorEnabled.ts?raw";

const noop = () => {};
const settingsProps: SettingsModalProps = {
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
const panelProps = {
  chatMessages: [],
  chatInput: "",
  setChatInput: noop,
  isRagMode: false,
  setIsRagMode: noop,
  chatLoading: false,
  handleChatSend: noop,
  showFullChatTooltip: false,
  setShowFullChatTooltip: noop,
  chatEndRef: { current: null },
  lockedCapabilities: [],
};

describe("the mentor ships off", () => {
  it("shows an off panel with one way to turn it on, and no chat box", () => {
    const html = renderToString(<MentorPanel {...panelProps} enabled={false} onTurnOn={noop} />);
    expect(html).toContain('data-qa="mentor-off"');
    expect(html).toContain("Turn the mentor on");
    expect(html.includes("chat-input")).toBe(false);
    expect(html).not.toMatch(/Download/);
  });

  it("still shows the chat once it is on", () => {
    const html = renderToString(<MentorPanel {...panelProps} enabled onTurnOn={noop} />);
    expect(html).not.toContain('data-qa="mentor-off"');
    expect(html.includes("chat-input")).toBe(true);
  });

  it("offers the switch in Settings, and hides the model download while off", () => {
    const off = renderToString(<SettingsModal {...settingsProps} mentorEnabled={false} setMentorEnabled={noop} />);
    expect(off).toMatch(/id="settings-mentor-on"/);
    expect(off).not.toMatch(/id="settings-mentor-on"[^>]*checked/);
    expect(off).toContain('data-qa="settings-mentor-off"');
    expect(off).not.toContain("Download the mentor model");
    const on = renderToString(<SettingsModal {...settingsProps} mentorEnabled setMentorEnabled={noop} />);
    expect(on).toMatch(/id="settings-mentor-on"[^>]*checked/);
    expect(on).toContain("Download the mentor model");
  });

  it("is off until the app says otherwise, and the app wires the choice through", () => {
    expect(hookSrc).toContain("useState(false)");
    expect(hookSrc).toContain('"get_mentor_enabled"');
    expect(hookSrc).toContain('"set_mentor_enabled"');
    expect(appSrc).toContain("useMentorEnabled()");
    expect(appSrc).toContain("mentorOn={mentorOn.enabled}");
    expect(appSrc).toContain("enabled={mentorOn.enabled}");
  });
});
