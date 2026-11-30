import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import appSrc from "../../App.tsx?raw";
import { menuActions, MENU_TABLE } from "../../menu/menuTable";
import { helpActions } from "./helpActions";
import { UninstallModal } from "./UninstallModal";
import { BUNDLE_ID, REMOVE_ONE_PACK, UNINSTALL_GUIDE, orderedGuide, uninstallOs } from "./uninstallGuide";

const noop = () => {};

// A written copy of the uninstall steps may sit beside this checkout. The comparison below runs when it does and is
// skipped when it does not.
const uninstallDoc = Object.values(
  import.meta.glob<string>("../../../../docs/UNINSTALL.md", { query: "?raw", import: "default", eager: true }),
)[0];

describe("Help > Uninstalling Journeyman", () => {
  it("is a Help menu item in every build, and in the toolbar's Help menu", () => {
    const item = menuActions().find((a) => a.id === "help.uninstall");
    expect(item?.label).toBe("Uninstalling Journeyman");
    expect(item?.path).toBe("Help");
    expect(menuActions(MENU_TABLE, { storeBuild: true }).map((a) => a.id)).toContain("help.uninstall");
    expect(helpActions({}, false).map((a) => a.id)).toContain("help.uninstall");
    expect(helpActions({}, true).map((a) => a.id)).toContain("help.uninstall");
  });

  it("opens the uninstall page", () => {
    expect(appSrc).toContain('"help.uninstall": () => setUninstallOpen(true)');
    expect(appSrc).toContain("{uninstallOpen && <UninstallModal onClose={() => setUninstallOpen(false)} />}");
  });
});

describe("the uninstall page", () => {
  it("is a labelled dialog that covers macOS, Windows and Linux", () => {
    const html = renderToStaticMarkup(<UninstallModal onClose={noop} os={null} />);
    expect(html).toMatch(/role="dialog"[^>]*aria-labelledby="uninstall-title"/);
    expect(html).toContain('<h2 id="uninstall-title" class="settings-title">Uninstalling Journeyman</h2>');
    const headings = [...html.matchAll(/<h3 id="uninstall-(\w+)">/g)].map((m) => m[1]);
    expect(headings).toEqual(["mac", "windows", "linux"]);
    expect(html).toContain('aria-label="Close Uninstalling Journeyman"');
  });

  it("puts this computer's system first", () => {
    const html = renderToStaticMarkup(<UninstallModal onClose={noop} os="linux" />);
    expect([...html.matchAll(/<h3 id="uninstall-(\w+)">/g)].map((m) => m[1])).toEqual(["linux", "mac", "windows"]);
    expect(orderedGuide("windows")[0].os).toBe("windows");
  });

  it("names every folder, the NSIS uninstaller's checkbox and the commands", () => {
    const html = renderToStaticMarkup(<UninstallModal onClose={noop} os="windows" />);
    expect(html).toContain(`<code style="word-break:break-all">%APPDATA%\\${BUNDLE_ID}</code>`);
    expect(html).toContain(`~/.local/share/${BUNDLE_ID}`);
    expect(html).toContain(`~/Library/Application Support/${BUNDLE_ID}`);
    expect(html).toContain("Delete the application data");
    expect(html).toContain("Remove-Item -Recurse -Force");
    expect(html).toContain("DeleteAppContainerProfile(&quot;Journeyman.Cage.v1&quot;)");
    expect(html).not.toMatch(/<a\b/);
  });

  it("tells which system the window runs on from its user agent", () => {
    expect(uninstallOs("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15")).toBe("mac");
    expect(uninstallOs("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Edg/130.0")).toBe("windows");
    expect(uninstallOs("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15")).toBe("linux");
    expect(uninstallOs("")).toBeNull();
  });
});

// The page and the written copy say the same things: each folder the page names, and each line of each command.
describe.skipIf(uninstallDoc === undefined)("the uninstall page and its written copy", () => {
  const doc = (uninstallDoc ?? "").replace(/`/g, "");
  for (const s of UNINSTALL_GUIDE) {
    it(`agree on ${s.title}`, () => {
      for (const f of s.folders) {
        const named = doc.includes(f.path) || doc.includes(f.path.replace(BUNDLE_ID, "<id>"));
        expect(named, f.path).toBe(true);
      }
      for (const line of s.command.code.split("\n")) {
        expect(doc, line).toContain(line.trim());
      }
    });
  }

  it("both say how to remove one pack and keep the app", () => {
    expect(REMOVE_ONE_PACK).toContain("open the Library and choose Remove…");
    expect(renderToStaticMarkup(<UninstallModal onClose={noop} os="linux" />)).toContain(
      "choose Remove… on the pack&#x27;s card",
    );
    expect(doc).toContain("## Removing one pack");
    expect(doc).toContain("Library, Remove…");
    expect(doc).toContain("Also delete my work and progress for this pack");
  });
});
