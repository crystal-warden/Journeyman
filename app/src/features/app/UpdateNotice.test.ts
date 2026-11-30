import { describe, expect, it } from "vitest";
import updaterRs from "../../../src-tauri/src/updater.rs?raw";
import libRs from "../../../src-tauri/src/lib.rs?raw";
import appSrc from "../../App.tsx?raw";
import menus from "../../menu/menus.json";

/**
 * Updates only when the learner asks: the app never goes online on its own, which is what keeps
 * "Journeyman sends nothing on its own" (Report a Problem) literally true.
 */
describe("app updates", () => {
  it("are never checked at start", () => {
    expect(libRs).not.toMatch(/updater::check_in_background|update_check\(/);
    expect(updaterRs).not.toContain("fn check_in_background");
  });

  it("are checked from Help, an item the store build and a build without the updater leave out", () => {
    const help = menus.menus.find((m) => m.id === "help")!;
    const item = help.items.find((i) => "id" in i && i.id === "help.checkUpdates") as
      { directOnly?: boolean; updaterOnly?: boolean } | undefined;
    expect(item?.directOnly).toBe(true);
    expect(item?.updaterOnly).toBe(true);
    expect(appSrc).toContain('"help.checkUpdates": () => setUpdateRequest((n) => n + 1)');
  });

  it("show their notice only in a build with the updater, never the store build, which Apple updates", () => {
    expect(appSrc).toContain("{!storeBuild && updater && <UpdateNotice request={updateRequest} />}");
  });
});
