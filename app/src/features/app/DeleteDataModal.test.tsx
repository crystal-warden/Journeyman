import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DeleteDataDialog } from "./DeleteDataModal";

const noop = () => {};

describe("Delete My Data", () => {
  it("says what it deletes and what stays, and claims no legal compliance", () => {
    const html = renderToStaticMarkup(<DeleteDataDialog show onClose={noop} onConfirmPurge={noop} dataFolder={null} />);
    expect(html).toContain("your Practice Record");
    expect(html).toContain("Installed packs stay installed.");
    expect(html).not.toContain("activations");
    expect(html).toContain("the mentor model stay");
    expect(html).toContain("on this computer");
    expect(html).not.toMatch(/GDPR|CCPA|compliant|verifiable/i);
    expect(html).toContain("Delete My Data");
  });

  it("names the data folder that keeps the packs, toolchains and model, and what uninstalling does with it", () => {
    const html = renderToStaticMarkup(
      <DeleteDataDialog
        show
        onClose={noop}
        onConfirmPurge={noop}
        dataFolder="/home/learner/.local/share/com.crystalwarden.journeyman"
      />,
    );
    expect(html).toContain("<code");
    expect(html).toContain("/home/learner/.local/share/com.crystalwarden.journeyman");
    expect(html).toContain("the uninstaller that comes with the setup program offers");
    expect(html).toContain("macOS or Linux leaves it in place");
  });

  it("points to Help > Uninstalling Journeyman for removing everything, in words, not a link", () => {
    const html = renderToStaticMarkup(<DeleteDataDialog show onClose={noop} onConfirmPurge={noop} dataFolder={null} />);
    expect(html).toContain("Help &gt; Uninstalling Journeyman explains how to remove everything");
    expect(html).not.toMatch(/<a\b/);
  });
});
