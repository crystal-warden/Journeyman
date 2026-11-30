import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { TopBar } from "../../components/TopBar";
import { SettingsModal } from "./SettingsModal";

// A pack whose manifest says `mentor: false` is an edition with no AI in it (a publisher's choice).
describe("an edition without a mentor", () => {
  it("shows no AI-disclosure badge, since nothing on screen is generated", () => {
    expect(renderToString(<TopBar />)).toContain("AI-Disclosure Active");
    expect(renderToString(<TopBar aiActive={false} />)).not.toContain("AI-Disclosure Active");
  });

  it("says in Settings that the edition has no mentor, not that the computer cannot run one", () => {
    const props = {
      onClose: () => {},
      theme: "dark",
      setTheme: () => {},
      fontSize: "normal",
      setFontSize: () => {},
      readingFont: "inter",
      setReadingFont: () => {},
      codeFont: "jetbrains-mono",
      setCodeFont: () => {},
      mentorAvailable: false,
    } as never as Parameters<typeof SettingsModal>[0];
    const edition = renderToString(<SettingsModal {...props} packHasNoMentor />);
    expect(edition).toContain("This edition has no mentor");
    expect(edition).not.toContain("This computer runs no local mentor model");
    expect(renderToString(<SettingsModal {...props} />)).toContain("This computer runs no local mentor model");
  });
});
