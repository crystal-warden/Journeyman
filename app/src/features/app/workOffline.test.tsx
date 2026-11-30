// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { mount, violations } from "../../a11y/axeRender";
import { invoke } from "@tauri-apps/api/core";
import offlineRs from "../../../src-tauri/src/offline.rs?raw";
import { SettingsModal, type SettingsModalProps } from "./SettingsModal";
import { UpdateNotice } from "./UpdateNotice";
import { ModelDownloaderModal } from "./ModelDownloaderModal";
import { PackVersions } from "../library/PackVersions";
import { optionsActions } from "./helpActions";
import { OFFLINE_PREFIX, offlineReason } from "./workOffline";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

const REFUSAL_DOWNLOAD = "Network connection is turned off. Turn on Network connection in Settings to download this.";
const REFUSAL_CHECK = "Network connection is turned off. Turn on Network connection in Settings to check for updates.";

const noop = () => {};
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

afterEach(() => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async () => null);
  document.body.innerHTML = "";
});

describe("the Work offline setting", () => {
  it("is shown as Network connection, a labelled checkbox in Settings > Data, checked by default, described by what it stops", async () => {
    const set = vi.fn();
    const { container, unmount } = await mount(<SettingsModal {...props} workOffline={false} setWorkOffline={set} />);
    const box = container.querySelector<HTMLInputElement>("#settings-offline")!;
    expect(box.type).toBe("checkbox");
    expect(box.checked).toBe(true);
    expect(container.querySelector('label[for="settings-offline"]')?.textContent).toBe("Network connection");
    const hint = document.getElementById(box.getAttribute("aria-describedby")!)!;
    for (const what of ["pack update", "tools", "mentor"]) expect(hint.textContent).toContain(what);
    // In the Data section, before the backup and Delete My Data.
    const data = container.querySelector('[aria-labelledby="settings-data-heading"]')!;
    expect(data.contains(box)).toBe(true);
    expect(data.textContent!.indexOf("Network connection")).toBeLessThan(
      data.textContent!.indexOf("Save a private backup"),
    );
    await act(async () => box.click());
    expect(set).toHaveBeenCalledWith(true);
    expect(await violations(container)).toEqual([]);
    await unmount();
  });

  it("is unchecked while offline, and says so when the choice could not be kept", async () => {
    const { container, unmount } = await mount(
      <SettingsModal {...props} workOffline setWorkOffline={noop} workOfflineSaveError="disk full" />,
    );
    expect(container.querySelector<HTMLInputElement>("#settings-offline")!.checked).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "could not be kept for next time: disk full",
    );
    await unmount();
  });

  it("is also a check item in the Options menu", () => {
    const item = optionsActions({}, false).find((a) => a.id === "app.workOffline");
    expect(item).toMatchObject({ label: "Network Connection", check: true });
    expect(optionsActions({}, true).some((a) => a.id === "app.workOffline")).toBe(true);
  });

  it("recognises the refusal Rust writes, word for word", () => {
    expect(offlineRs).toContain(`pub const OFFLINE_PREFIX: &str = "${OFFLINE_PREFIX}";`);
    expect(offlineReason(REFUSAL_DOWNLOAD)).toBe(REFUSAL_DOWNLOAD);
    expect(offlineReason(new Error(REFUSAL_CHECK))).toBe(REFUSAL_CHECK);
    expect(offlineReason("The download server answered 404")).toBeNull();
  });
});

describe("a request refused while working offline", () => {
  it("says the reason in the update notice, not a failure", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "update_check") throw REFUSAL_CHECK;
      return null;
    });
    const { container, unmount } = await mount(<UpdateNotice request={1} />);
    await act(async () => {});
    const notice = container.querySelector('[data-qa="update-notice"]')!;
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.textContent).toContain(REFUSAL_CHECK);
    expect(notice.textContent).not.toContain("Could not check");
    await unmount();
  });

  it("says the reason under the pack's Check for updates button", async () => {
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "check_pack_update") throw REFUSAL_CHECK;
      return null;
    });
    const { container, unmount } = await mount(
      <PackVersions pack={{ id: "python", name: "Python", version: "1.0.0" }} onChanged={noop} />,
    );
    await act(async () => container.querySelector<HTMLButtonElement>('[data-qa="check-update-python"]')!.click());
    expect(container.querySelector('[role="status"]')?.textContent).toBe(REFUSAL_CHECK);
    await unmount();
  });

  it("says the reason in the model download, without calling it an error", async () => {
    const { container, unmount } = await mount(
      <ModelDownloaderModal
        show
        downloadComplete={false}
        isDownloading={false}
        downloadProgress={null}
        downloadError={REFUSAL_DOWNLOAD}
        onDecline={noop}
        onStartDownload={noop}
      />,
    );
    const alert = container.querySelector('[role="alert"]')!;
    expect(alert.textContent).toBe(REFUSAL_DOWNLOAD);
    await unmount();
  });
});
