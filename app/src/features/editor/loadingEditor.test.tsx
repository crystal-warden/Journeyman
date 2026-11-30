// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { mount } from "../../a11y/axeRender";
import { IdePanel } from "./IdePanel";
import { useUiStore } from "../../store/uiStore";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const panel = () => (
  <IdePanel
    activeFile="new.py"
    openFiles={["old.py", "new.py"]}
    onSelectFile={() => {}}
    onCloseFile={() => {}}
    onCommitToRecord={async () => ({ manifestHash: "", compile: "" })}
    saveState="clean"
    theme="dark"
    hasToolchain
  />
);
const editable = (c: HTMLElement) => c.querySelector(".cm-content")?.getAttribute("contenteditable");

describe("the editor while the file just opened is still being read", () => {
  it("takes no typing until the file's text is loaded, so typing never stands in for the file", async () => {
    (window as unknown as { __TAURI_INTERNALS__: object }).__TAURI_INTERNALS__ = {};
    useUiStore.setState({ codeBuffers: { "old.py": "print(1)\n" } });
    const m = await mount(panel());
    expect(editable(m.container)).toBe("false");
    const { act } = await import("react");
    await act(async () => {
      useUiStore.getState().updateCode("new.py", "x = 1\n");
    });
    expect(editable(m.container)).toBe("true");
    await m.unmount();
    delete (window as unknown as { __TAURI_INTERNALS__?: object }).__TAURI_INTERNALS__;
  });
});
