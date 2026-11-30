import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { IdePanel } from "./IdePanel";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

/** The editor with no file open, under a pack with a toolchain or with no pack at all. */
function emptyEditor(hasToolchain?: boolean): string {
  return renderToStaticMarkup(
    <IdePanel
      activeFile=""
      openFiles={[]}
      onSelectFile={() => {}}
      onCloseFile={() => {}}
      onCommitToRecord={async () => ({ manifestHash: "", compile: "" })}
      saveState="clean"
      theme="dark"
      hasToolchain={hasToolchain}
    />,
  );
}

describe("the editor with no file open", () => {
  it("under a pack with a toolchain, says a file is missing and how to make one, not that a pack is", () => {
    const html = emptyEditor(true);
    expect(html).toContain("No file is open.");
    expect(html.replace(/\s+/g, " ")).toContain(
      "Make a project in the terminal, as the reading says, or create a file in Files, then open it here.",
    );
    expect(html).not.toContain("Load a content pack");
  });

  it("with no pack open, asks for a pack that brings a coding environment", () => {
    for (const html of [emptyEditor(false), emptyEditor(undefined)]) {
      expect(html).toContain("No editor workspace.");
      expect(html.replace(/\s+/g, " ")).toContain("Load a content pack that brings a coding environment");
      expect(html).not.toContain("No file is open.");
    }
  });
});
